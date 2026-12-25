/**
 * Story generation via Gemini on Vertex AI (story-model.js).
 * Auth is Application Default Credentials.
 * The HTTP client and the auth client are injected, so no network is used.
 */

const { generateStoryJson, parseStoryJson } = require('../story-model');

const STORY = { name: 'Rani Abbakka', title: 'The Fearless Queen', content: 'She fought.\nAnd won.', shareableQuote: 'Fearless.' };
const PROMPT = 'You write Indian history stories.\n\nGeneration Metadata:\n- Story Date Key: 2026-12-07';

function vertexReply(text, finishReason = 'STOP') {
    return { data: { candidates: [{ content: { parts: [{ text }] }, finishReason }] } };
}

function makeDeps(reply, env = {}) {
    const http = { post: jest.fn().mockResolvedValue(reply) };
    const auth = {
        getAccessToken: jest.fn().mockResolvedValue('test-access-token'),
        getProjectId: jest.fn().mockResolvedValue('adc-project')
    };
    return { http, auth, env, log: jest.fn() };
}

describe('generateStoryJson', () => {
    test('calls the Vertex AI Gemini endpoint built from VERTEX_* settings', async () => {
        const deps = makeDeps(vertexReply(JSON.stringify(STORY)), {
            VERTEX_PROJECT: 'my-proj', VERTEX_LOCATION: 'europe-west4', VERTEX_MODEL: 'gemini-9-test'
        });
        await generateStoryJson(PROMPT, deps);
        expect(deps.http.post.mock.calls[0][0]).toBe(
            'https://europe-west4-aiplatform.googleapis.com/v1/projects/my-proj/locations/europe-west4/publishers/google/models/gemini-9-test:generateContent'
        );
    });

    test('defaults: project from ADC, the global endpoint, gemini-3.5-flash', async () => {
        const deps = makeDeps(vertexReply(JSON.stringify(STORY)));
        await generateStoryJson(PROMPT, deps);
        expect(deps.http.post.mock.calls[0][0]).toBe(
            'https://aiplatform.googleapis.com/v1/projects/adc-project/locations/global/publishers/google/models/gemini-3.5-flash:generateContent'
        );
    });

    test('the global location uses the un-prefixed host', async () => {
        const deps = makeDeps(vertexReply(JSON.stringify(STORY)), { VERTEX_LOCATION: 'global', VERTEX_MODEL: 'gemini-9-test' });
        await generateStoryJson(PROMPT, deps);
        expect(deps.http.post.mock.calls[0][0]).toBe(
            'https://aiplatform.googleapis.com/v1/projects/adc-project/locations/global/publishers/google/models/gemini-9-test:generateContent'
        );
    });

    test('authenticates with a short-lived Bearer token and sends no API key', async () => {
        const deps = makeDeps(vertexReply(JSON.stringify(STORY)), { CLAUDE_API_KEY: 'must-not-be-used' });
        await generateStoryJson(PROMPT, deps);
        const headers = deps.http.post.mock.calls[0][2].headers;
        expect(headers.Authorization).toBe('Bearer test-access-token');
        expect(Object.keys(headers).map(h => h.toLowerCase())).not.toContain('x-api-key');
        expect(JSON.stringify(deps.http.post.mock.calls[0])).not.toContain('must-not-be-used');
    });

    test('sends the base prompt as system instruction and the metadata as the user turn', async () => {
        const deps = makeDeps(vertexReply(JSON.stringify(STORY)));
        await generateStoryJson(PROMPT, deps);
        const body = deps.http.post.mock.calls[0][1];
        expect(body.systemInstruction.parts[0].text).toBe('You write Indian history stories.');
        expect(body.contents).toEqual([
            { role: 'user', parts: [{ text: 'Generation Metadata:\n- Story Date Key: 2026-12-07' }] }
        ]);
    });

    test('asks for JSON output with the four story fields', async () => {
        const deps = makeDeps(vertexReply(JSON.stringify(STORY)));
        await generateStoryJson(PROMPT, deps);
        const cfg = deps.http.post.mock.calls[0][1].generationConfig;
        expect(cfg.responseMimeType).toBe('application/json');
        expect(Object.keys(cfg.responseSchema.properties).sort()).toEqual(['content', 'name', 'shareableQuote', 'title']);
        expect(cfg.responseSchema.required).toEqual(['name', 'title', 'content', 'shareableQuote']);
    });

    test('returns the parsed story, joining multiple response parts', async () => {
        const text = JSON.stringify(STORY);
        const reply = { data: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: text.slice(0, 20) }, { text: text.slice(20) }] } }] } };
        await expect(generateStoryJson(PROMPT, makeDeps(reply))).resolves.toEqual(STORY);
    });

    test('rejects a reply without name or content', async () => {
        const deps = makeDeps(vertexReply(JSON.stringify({ title: 'only a title' })));
        await expect(generateStoryJson(PROMPT, deps)).rejects.toThrow('did not return a valid story JSON payload');
    });

    test('reports the finish reason when the reply was cut off or blocked', async () => {
        const deps = makeDeps(vertexReply('{"name": "Trunc', 'MAX_TOKENS'));
        await expect(generateStoryJson(PROMPT, deps)).rejects.toThrow('MAX_TOKENS');
    });

    test('rejects an empty candidates list', async () => {
        const deps = makeDeps({ data: { candidates: [] } });
        await expect(generateStoryJson(PROMPT, deps)).rejects.toThrow('Invalid response from Vertex AI');
    });

    test.each([
        ['VERTEX_PROJECT', 'bad/../proj'],
        ['VERTEX_LOCATION', 'evil.example.com/x'],
        ['VERTEX_MODEL', 'm?x=1']
    ])('refuses an unsafe %s before any request is made', async (name, value) => {
        const deps = makeDeps(vertexReply(JSON.stringify(STORY)), { [name]: value });
        await expect(generateStoryJson(PROMPT, deps)).rejects.toThrow(`invalid ${name}`);
        expect(deps.http.post).not.toHaveBeenCalled();
    });

    test('fails clearly when no access token is available', async () => {
        const deps = makeDeps(vertexReply(JSON.stringify(STORY)));
        deps.auth.getAccessToken.mockResolvedValue(null);
        await expect(generateStoryJson(PROMPT, deps)).rejects.toThrow('No Google access token');
        expect(deps.http.post).not.toHaveBeenCalled();
    });

    test('never logs the access token', async () => {
        const deps = makeDeps(vertexReply(JSON.stringify(STORY)));
        await generateStoryJson(PROMPT, deps);
        expect(JSON.stringify(deps.log.mock.calls)).not.toContain('test-access-token');
    });
});

describe('parseStoryJson', () => {
    test('parses plain JSON', () => {
        expect(parseStoryJson(JSON.stringify(STORY))).toEqual(STORY);
    });

    test('parses JSON inside a ```json fence', () => {
        expect(parseStoryJson('```json\n' + JSON.stringify(STORY) + '\n```')).toEqual(STORY);
    });

    test('repairs literal newlines inside content', () => {
        const broken = '{"name": "A", "content": "line one\nline two", "shareableQuote": "q"}';
        expect(parseStoryJson(broken).content).toBe('line one\nline two');
    });

    test('returns null for text that is not a story', () => {
        expect(parseStoryJson('sorry, I cannot do that')).toBeNull();
        expect(parseStoryJson('{"title": "no name"}')).toBeNull();
    });
});
