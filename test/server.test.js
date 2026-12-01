const tap = require('tap');
const supertest = require('supertest');
const app = require('../app');

const server = supertest(app);
const mockUser = {
    name: 'Clark Kent',
    email: 'clark@superman.com',
    password: 'Krypt()n8',
    preferences: ['movies', 'comics']
};

tap.test('news aggregator API', async (t) => {
    const originalApiKey = process.env.GNEWS_API_KEY;
    const originalFetch = global.fetch;

    try {
        delete process.env.GNEWS_API_KEY;
        let response = await server.post('/users/signup').send(mockUser);
        t.equal(response.status, 200, 'signup succeeds');
        t.notOk(response.body.user.password, 'password hash is not exposed');

        response = await server.post('/users/signup').send(mockUser);
        t.equal(response.status, 409, 'duplicate email is rejected');

        response = await server.post('/users/signup').send({
            name: mockUser.name,
            password: mockUser.password
        });
        t.equal(response.status, 400, 'signup validates required fields');

        response = await server.post('/users/login').send({
            email: mockUser.email,
            password: 'wrongpassword'
        });
        t.equal(response.status, 401, 'login rejects an incorrect password');

        response = await server.post('/users/login').send({
            email: mockUser.email.toUpperCase(),
            password: mockUser.password
        });
        t.equal(response.status, 200, 'login normalizes email');
        t.type(response.body.token, 'string', 'login returns a JWT');
        const token = response.body.token;
        const authenticated = { Authorization: `Bearer ${token}` };

        response = await server.get('/users/preferences');
        t.equal(response.status, 401, 'preferences require authentication');

        response = await server.get('/users/preferences').set(authenticated);
        t.equal(response.status, 200);
        t.same(response.body.preferences, mockUser.preferences);

        response = await server.put('/users/preferences')
            .set(authenticated)
            .send({ preferences: ['movies', 'comics', 'games'] });
        t.equal(response.status, 200, 'preferences can be updated');
        t.same(response.body.preferences, ['movies', 'comics', 'games']);

        response = await server.get('/news').set(authenticated);
        t.equal(response.status, 503, 'news reports missing provider configuration');

        process.env.GNEWS_API_KEY = 'test-api-key';
        let fetchCount = 0;
        global.fetch = async (url) => {
            fetchCount += 1;
            t.match(url.searchParams.get('q'), /movies OR comics OR games/);
            return {
                ok: true,
                json: async () => ({
                    articles: [{
                        title: 'Test headline',
                        description: 'A test article',
                        url: 'https://example.com/article',
                        image: null,
                        publishedAt: '2026-10-14T00:00:00Z',
                        source: { name: 'Example News' }
                    }]
                })
            };
        };

        response = await server.get('/news').set(authenticated);
        t.equal(response.status, 200, 'news can be fetched');
        t.equal(response.body.news[0].title, 'Test headline');
        t.equal(response.body.cached, false);

        response = await server.get('/news').set(authenticated);
        t.equal(response.status, 200, 'cached news can be fetched');
        t.equal(response.body.cached, true);
        t.equal(fetchCount, 1, 'cached result avoids a second provider request');

        response = await server.get('/news');
        t.equal(response.status, 401, 'news requires authentication');
    } finally {
        if (originalApiKey === undefined) delete process.env.GNEWS_API_KEY;
        else process.env.GNEWS_API_KEY = originalApiKey;
        global.fetch = originalFetch;
    }

    t.end();
});
