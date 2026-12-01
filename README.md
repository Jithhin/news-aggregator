# News Aggregator API

A REST API for user accounts, news preferences, and personalized headlines. Users and preferences are held in memory, so they are reset whenever the server restarts.

## Run locally

Requires Node.js 18 or newer.

```sh
npm install
$env:JWT_SECRET="replace-with-a-long-random-secret"
$env:GNEWS_API_KEY="your-gnews-api-key"
npm start
```

`JWT_SECRET` is required in production. In other environments, the API uses a local-only development secret if none is provided. `GNEWS_API_KEY` is required to fetch articles; without it, `GET /news` responds with `503 Service Unavailable`. The news route caches successful responses per user and preference set for five minutes.

## Endpoints

| Method | Path | Authentication | Purpose |
| --- | --- | --- | --- |
| `POST` | `/users/signup` | No | Create an account using `name`, `email`, `password` (at least 8 characters), and optional `preferences` (string array). |
| `POST` | `/users/login` | No | Verify `email` and `password`; returns a bearer JWT. |
| `GET` | `/users/preferences` | Bearer token | Read the current user's topics. |
| `PUT` | `/users/preferences` | Bearer token | Replace topics with a `preferences` string array. |
| `GET` | `/news` | Bearer token | Fetch GNews articles matching the user's topics. |

Errors use a JSON object with an `error` message. Configure `PORT` to change the default listening port (`3000`).

## Tests

```sh
npm test
```
