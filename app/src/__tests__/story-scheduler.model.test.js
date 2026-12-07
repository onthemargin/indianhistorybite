/**
 * The scheduler generates stories through story-model.js (Gemini on Vertex AI).
 */

const mockStore = new Map();
jest.mock('../storage', () => ({
    createStorage: () => ({
        read: async (key, fallback) => (mockStore.has(key) ? mockStore.get(key) : fallback),
        write: async (key, value) => { mockStore.set(key, value); }
    })
}));
jest.mock('../story-model', () => ({ generateStoryJson: jest.fn() }));
jest.mock('axios', () => ({ post: jest.fn() }));

const { generateStoryJson } = require('../story-model');
const axios = require('axios');

describe('story-scheduler uses the Vertex story model', () => {
    let scheduler;

    beforeEach(() => {
        mockStore.clear();
        generateStoryJson.mockReset();
        axios.post.mockReset();
        delete process.env.PUSH_NOTIFICATION_AUDIENCE;
        delete process.env.CLAUDE_API_KEY;
        process.env.PROMPT_TEXT = 'Write a story.';
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
        scheduler = require('../story-scheduler');
    });

    afterEach(() => jest.restoreAllMocks());

    test('generates and stores a story with no CLAUDE_API_KEY set', async () => {
        generateStoryJson.mockResolvedValue({ name: 'Ahilyabai', title: 'T', content: 'C', shareableQuote: 'Q' });

        const result = await scheduler.generateAndStoreDailyStory({ storyDateKey: '2026-12-07' });

        expect(result.error).toBeNull();
        expect(result.response.name).toBe('Ahilyabai');
        expect(mockStore.get('stories/2026-12-07').story.content).toBe('C');
        expect(mockStore.get('current-story').storyDateKey).toBe('2026-12-07');
        expect(axios.post).not.toHaveBeenCalled();
    });

    test('passes the base prompt plus generation metadata to the model', async () => {
        generateStoryJson.mockResolvedValue({ name: 'N', content: 'C' });

        await scheduler.generateAndStoreDailyStory({ storyDateKey: '2026-12-07' });

        const prompt = generateStoryJson.mock.calls[0][0];
        expect(prompt.startsWith('Write a story.\n\nGeneration Metadata:')).toBe(true);
        expect(prompt).toContain('- Story Date Key: 2026-12-07');
    });

    test('surfaces a model failure as a generation error', async () => {
        generateStoryJson.mockRejectedValue(new Error('Request failed with status code 403'));

        await expect(scheduler.generateAndStoreDailyStory({ storyDateKey: '2026-12-07' })).rejects.toThrow('403');
        expect(mockStore.has('current-story')).toBe(false);
    });

    test('the daily job still delivers push notifications over HTTP', async () => {
        process.env.PUSH_NOTIFICATION_AUDIENCE = 'test-audience';
        mockStore.set('push-subscriptions', { subscriptions: [{ subscription: { endpoint: 'https://push.example/abc' } }] });
        generateStoryJson.mockResolvedValue({ name: 'N', title: 'T', content: 'C', shareableQuote: 'Q' });
        axios.post.mockResolvedValue({ status: 201, data: '' });

        const result = await scheduler.runDailyStoryJob({ storyDateKey: '2026-12-08' });

        expect(axios.post.mock.calls[0][0]).toBe('https://push.example/abc');
        expect(result.notificationSummary.sent).toBe(1);
        expect(result.notificationSummary.failed).toBe(0);
    });

    test('source no longer references Anthropic', () => {
        const source = require('fs').readFileSync(require.resolve('../story-scheduler'), 'utf8');
        expect(source).not.toMatch(/anthropic|CLAUDE_API_KEY|x-api-key/i);
    });
});
