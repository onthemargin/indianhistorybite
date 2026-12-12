/**
 * The notifications feature (web push opt-in, subscription storage, delivery
 * tracking) was removed on 2026-12-12. These tests keep it removed.
 */
const fs = require('fs');
const path = require('path');
const fsp = require('fs/promises');

jest.mock('google-auth-library', () => ({
    OAuth2Client: jest.fn().mockImplementation(() => ({
        verifyIdToken: async () => ({
            getPayload: () => ({ email: 'scheduler-invoker@test-project.iam.gserviceaccount.com', email_verified: true })
        })
    }))
}));
jest.mock('../story-model', () => ({ generateStoryJson: jest.fn() }));

process.env.PORT = '0';
process.env.BASE_PATH = '/indianhistorybite';
process.env.PROMPT_TEXT = 'Test prompt for unit tests';
process.env.APP_API_KEY = 'test-api-key-12345';
process.env.OIDC_ALLOWED_SA = 'scheduler-invoker@test-project.iam.gserviceaccount.com';
process.env.OIDC_AUDIENCE = 'https://app.gyatso.me/indianhistorybite/api/jobs/daily-story';

const supertest = require('supertest');
const express = require('express');
const { generateStoryJson } = require('../story-model');

const publicDir = path.resolve(__dirname, '../public');
const runtimeDataDir = path.resolve(__dirname, '../../../runtime/data');
const API_KEY = { 'x-api-key': 'test-api-key-12345' };

let server;
let request;

beforeAll((done) => {
    fsp.mkdir(runtimeDataDir, { recursive: true }).then(() => {
        const originalListen = express.application.listen;
        express.application.listen = function () {
            server = originalListen.call(this, 0, '127.0.0.1', () => {
                request = supertest(server);
                express.application.listen = originalListen;
                done();
            });
            return server;
        };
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

describe('notification endpoints are gone', () => {
    const subscription = {
        endpoint: 'https://push.example/abc',
        keys: { p256dh: 'A'.repeat(40), auth: 'B'.repeat(16) }
    };

    it.each([
        ['post', '/indianhistorybite/api/push/subscribe', { subscription }],
        ['post', '/api/push/subscribe', { subscription }],
        ['post', '/indianhistorybite/api/push/unsubscribe', { subscription }],
        ['post', '/api/push/unsubscribe', { subscription }],
        ['post', '/indianhistorybite/api/push/delivery-status', { endpoint: subscription.endpoint, status: 'sent' }],
        ['post', '/api/push/delivery-status', { endpoint: subscription.endpoint, status: 'sent' }],
        ['get', '/indianhistorybite/api/config', null],
        ['get', '/api/config', null],
        ['get', '/indianhistorybite/api/admin/status', null],
        ['get', '/api/admin/status', null]
    ])('%s %s returns 404', async (method, url, body) => {
        const req = request[method](url).set(API_KEY);
        const res = body ? await req.send(body) : await req;
        expect(res.status).toBe(404);
    });

    it('does not serve a service worker', async () => {
        const res = await request.get('/indianhistorybite/service-worker.js');
        expect(res.status).toBe(404);
    });
});

describe('stories carry no notification fields', () => {
    it('GET /api/result omits notification fields even for old stored records', async () => {
        await fsp.writeFile(path.join(runtimeDataDir, 'current-story.json'), JSON.stringify({
            story: { name: 'N', title: 'T', content: 'C', shareableQuote: 'Q' },
            generatedAt: '2026-12-01T02:00:00.000Z',
            storyDateKey: '2026-12-01',
            notificationSent: false,
            notification: { title: 'N', body: 'Q', url: '/indianhistorybite/?story=2026-12-01' }
        }));

        const res = await request.get('/indianhistorybite/api/result');

        expect(res.status).toBe(200);
        expect(res.body.response.name).toBe('N');
        expect(res.body).not.toHaveProperty('notificationSent');
        expect(res.body).not.toHaveProperty('notification');
    });

    it('the daily job generates the story and reports no notification summary', async () => {
        generateStoryJson.mockResolvedValue({ name: 'Job', title: 'T', content: 'C', shareableQuote: 'Q' });

        const res = await request.post('/indianhistorybite/api/jobs/daily-story')
            .set('Authorization', 'Bearer test-token')
            .send({ storyDateKey: '2026-12-02' });

        expect(res.status).toBe(200);
        expect(res.body.result.storyCreated).toBe(true);
        expect(res.body.result).not.toHaveProperty('notificationSummary');
        expect(res.body.result.storyRecord).not.toHaveProperty('notificationSent');
        expect(res.body.result.storyRecord).not.toHaveProperty('notification');
    });
});

describe('no notification code remains', () => {
    const read = (file) => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

    it('the scheduler exports no push functions', () => {
        const scheduler = require('../story-scheduler');
        const leftovers = Object.keys(scheduler).filter((name) => /push|subscription|notification|ledger|adminstatus/i.test(name));
        expect(leftovers).toEqual([]);
    });

    it.each(['server.js', 'story-scheduler.js', 'security.js', 'storage.js'])('%s has no push code', (file) => {
        expect(read(file)).not.toMatch(/vapid|push[-_ ]?(subscri|notif|deliver|send|config)|notification|subscription/i);
    });

    it('the page has no opt-in UI or service worker', () => {
        expect(fs.existsSync(path.join(publicDir, 'service-worker.js'))).toBe(false);
        expect(read('public/index.html')).not.toMatch(/notification/i);
        expect(read('public/app.css')).not.toMatch(/notification/i);
        expect(read('public/app.js')).not.toMatch(/notification|serviceWorker|PushManager|vapid|api\/config/i);
    });
});
