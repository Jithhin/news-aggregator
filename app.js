const { randomUUID } = require('node:crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
const port = Number(process.env.PORT || 3000);
const jwtSecret = process.env.JWT_SECRET
    || (process.env.NODE_ENV === 'production' ? null : 'local-development-secret-change-before-deploying');
const tokenIssuer = 'news-aggregator-api';
const newsCacheTtlMs = 5 * 60 * 1000;
const newsCache = new Map();

if (!jwtSecret) {
    throw new Error('JWT_SECRET must be set when NODE_ENV is production');
}

class ApiError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const usersById = new Map();
const userIdsByEmail = new Map();

app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: true, limit: '10kb' }));

const asyncHandler = (handler) => (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
};

function normalizePreferences(preferences) {
    if (!Array.isArray(preferences) || preferences.length > 20) {
        throw new ApiError(400, 'Preferences must be an array of up to 20 topics');
    }

    const normalized = [];
    for (const preference of preferences) {
        if (typeof preference !== 'string' || !preference.trim() || preference.trim().length > 50) {
            throw new ApiError(400, 'Each preference must be a non-empty string of at most 50 characters');
        }
        const topic = preference.trim();
        if (!normalized.includes(topic)) normalized.push(topic);
    }
    return normalized;
}

function authenticate(req, res, next) {
    const authorization = req.get('authorization');
    const match = authorization && authorization.match(/^Bearer\s+(\S+)$/i);
    if (!match) return next(new ApiError(401, 'A valid bearer token is required'));

    try {
        const payload = jwt.verify(match[1], jwtSecret, { issuer: tokenIssuer });
        const user = usersById.get(payload.sub);
        if (!user) return next(new ApiError(401, 'Invalid or expired token'));
        req.user = user;
        return next();
    } catch (error) {
        if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
            return next(new ApiError(401, 'Invalid or expired token'));
        }
        return next(error);
    }
}

app.post('/users/signup', asyncHandler(async (req, res) => {
    const { name, email, password } = req.body || {};
    if (typeof name !== 'string' || !name.trim()) {
        throw new ApiError(400, 'A name is required');
    }
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        throw new ApiError(400, 'A valid email is required');
    }
    if (typeof password !== 'string' || password.length < 8) {
        throw new ApiError(400, 'Password must be at least 8 characters');
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (userIdsByEmail.has(normalizedEmail)) {
        throw new ApiError(409, 'An account with this email already exists');
    }

    const user = {
        id: randomUUID(),
        name: name.trim(),
        email: normalizedEmail,
        passwordHash: await bcrypt.hash(password, 12),
        preferences: normalizePreferences(req.body.preferences === undefined ? [] : req.body.preferences)
    };
    usersById.set(user.id, user);
    userIdsByEmail.set(user.email, user.id);

    res.status(200).json({
        message: 'User created successfully',
        user: { id: user.id, name: user.name, email: user.email, preferences: user.preferences }
    });
}));

app.post('/users/login', asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string') {
        throw new ApiError(400, 'Email and password are required');
    }

    const userId = userIdsByEmail.get(email.trim().toLowerCase());
    const user = userId && usersById.get(userId);
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
        throw new ApiError(401, 'Invalid email or password');
    }

    const token = jwt.sign({}, jwtSecret, {
        subject: user.id,
        issuer: tokenIssuer,
        expiresIn: '1h'
    });
    res.json({ token, tokenType: 'Bearer', expiresIn: 3600 });
}));

app.get('/users/preferences', authenticate, (req, res) => {
    res.json({ preferences: req.user.preferences });
});

app.put('/users/preferences', authenticate, (req, res) => {
    const preferences = normalizePreferences(req.body && req.body.preferences);
    req.user.preferences = preferences;
    res.json({ message: 'Preferences updated successfully', preferences });
});

app.get('/news', authenticate, asyncHandler(async (req, res) => {
    const apiKey = process.env.GNEWS_API_KEY;
    if (!apiKey) {
        throw new ApiError(503, 'News service is not configured; set GNEWS_API_KEY');
    }

    const cacheKey = `${req.user.id}:${JSON.stringify(req.user.preferences)}`;
    const cached = newsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
        return res.json({ news: cached.articles, cached: true });
    }
    if (cached) newsCache.delete(cacheKey);

    const query = req.user.preferences.length ? req.user.preferences.join(' OR ') : 'news';
    const url = new URL('https://gnews.io/api/v4/search');
    url.search = new URLSearchParams({
        q: query,
        lang: 'en',
        max: '10',
        apikey: apiKey
    });

    let response;
    try {
        response = await fetch(url);
    } catch (error) {
        console.error('News provider request failed:', error);
        throw new ApiError(502, 'News provider request failed');
    }
    if (!response.ok) {
        throw new ApiError(502, `News provider returned status ${response.status}`);
    }

    const result = await response.json();
    if (!result || !Array.isArray(result.articles)) {
        throw new ApiError(502, 'News provider returned an invalid response');
    }

    const articles = result.articles.map((article) => ({
        title: article.title,
        description: article.description,
        url: article.url,
        image: article.image,
        publishedAt: article.publishedAt,
        source: article.source && article.source.name
    }));
    newsCache.set(cacheKey, { articles, expiresAt: Date.now() + newsCacheTtlMs });
    res.json({ news: articles, cached: false });
}));

app.use((req, res, next) => next(new ApiError(404, 'Route not found')));

app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);

    const status = error instanceof ApiError ? error.status : error.status || 500;
    if (status >= 500 && !(error instanceof ApiError)) {
        console.error('Unhandled request error:', error);
    }
    const message = error instanceof ApiError
        ? error.message
        : status < 500 ? error.message : 'Internal server error';
    res.status(status).json({ error: message });
});

if (require.main === module) {
    app.listen(port, (error) => {
        if (error) {
            console.error('Unable to start server:', error);
            process.exitCode = 1;
            return;
        }
        console.log(`Server is listening on ${port}`);
    });
}

module.exports = app;
