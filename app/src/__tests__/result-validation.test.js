const path = require('path');
const fsp = require('fs/promises');

// Set env vars BEFORE requiring server
process.env.PORT = '0';
process.env.BASE_PATH = '/indianhistorybite';
process.env.PROMPT_TEXT = 'Test prompt for unit tests';
process.env.APP_API_KEY = 'test-api-key-12345';

const supertest = require('supertest');
const express = require('express');

let server;
let request;

const runtimeDataDir = path.resolve(__dirname, '../../../runtime/data');
const storiesDir = path.join(runtimeDataDir, 'stories');

beforeAll((done) => {
    fsp.mkdir(runtimeDataDir, { recursive: true })
        .then(() => fsp.mkdir(storiesDir, { recursive: true }))
        .then(() => fsp.unlink(path.join(runtimeDataDir, 'current-story.json')).catch(() => {}))
        .then(() => {
            const originalListen = express.application.listen;
            express.application.listen = function (...args) {
                server = originalListen.call(this, 0, '127.0.0.1', () => {
                    request = supertest(server);
                    express.application.listen = originalListen;
                    done();
                });
                return server;
            };

            const serverPath = require.resolve('../server');
            delete require.cache[serverPath];
            const secPath = require.resolve('../security');
            delete require.cache[secPath];
            const schedPath = require.resolve('../story-scheduler');
            delete require.cache[schedPath];

            require('../server');
        });
});

afterAll((done) => {
    if (server) {
        server.close(done);
    } else {
        done();
    }
});

// ── Path traversal protection ──────────────────────────────────
describe('GET /api/result path traversal protection', () => {
    it('rejects path traversal in ?story= parameter', async () => {
        const res = await request.get('/indianhistorybite/api/result?story=../../../etc/passwd');
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/invalid.*date/i);
    });

    it('rejects non-date strings in ?story= parameter', async () => {
        const res = await request.get('/indianhistorybite/api/result?story=not-a-date');
        expect(res.status).toBe(400);
    });

    it('rejects partial date formats', async () => {
        const res = await request.get('/indianhistorybite/api/result?story=2026-3-9');
        expect(res.status).toBe(400);
    });

    it('rejects dates with trailing content', async () => {
        const res = await request.get('/indianhistorybite/api/result?story=2026-03-29;DROP');
        expect(res.status).toBe(400);
    });

    it('accepts valid YYYY-MM-DD format (returns 404 for nonexistent)', async () => {
        const res = await request.get('/indianhistorybite/api/result?story=1947-08-15');
        expect(res.status).toBe(404);
        expect(res.body.error).toMatch(/1947-08-15/);
    });

    it('accepts no story parameter (returns current story)', async () => {
        const res = await request.get('/indianhistorybite/api/result');
        expect([200, 404]).toContain(res.status);
    });

    it('also validates storyDateKey alias', async () => {
        const res = await request.get('/indianhistorybite/api/result?storyDateKey=../../etc/passwd');
        expect(res.status).toBe(400);
    });
});
