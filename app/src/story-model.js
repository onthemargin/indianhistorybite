// Story generation with Gemini on Vertex AI.
//
// Uses Application Default Credentials (the runtime's Google identity). The
// Cloud Run service account needs Vertex AI access (roles/aiplatform.user).
// Optional settings: VERTEX_PROJECT, VERTEX_LOCATION, VERTEX_MODEL.

const axios = require('axios');

// Current Gemini models are served on the global endpoint (not us-central1).
const DEFAULT_LOCATION = 'global';
const DEFAULT_MODEL = 'gemini-3.5-flash';
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const METADATA_MARKER = '\n\nGeneration Metadata:';
// These values are interpolated into the request URL, so keep them to plain names.
const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/i;

const RESPONSE_SCHEMA = {
    type: 'OBJECT',
    properties: {
        name: { type: 'STRING' },
        title: { type: 'STRING' },
        content: { type: 'STRING' },
        shareableQuote: { type: 'STRING' }
    },
    required: ['name', 'title', 'content', 'shareableQuote']
};

let sharedAuth = null;
function defaultAuth() {
    if (!sharedAuth) {
        const { GoogleAuth } = require('google-auth-library');
        sharedAuth = new GoogleAuth({ scopes: [SCOPE] });
    }
    return sharedAuth;
}

function escapeRawControlChars(field) {
    const pattern = new RegExp(`"${field}":\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'gs');
    return (text) => text.replace(pattern, (match, value) => {
        const escaped = value.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
        return `"${field}": "${escaped}"`;
    });
}
const repairContent = escapeRawControlChars('content');
const repairQuote = escapeRawControlChars('shareableQuote');

// Returns the story object, or null when the text is not a usable story.
function parseStoryJson(text) {
    let candidate = String(text || '');
    const fenced = candidate.match(/```json\s*(\{[\s\S]*?\})\s*```/);
    if (fenced) {
        candidate = fenced[1];
    }

    let parsed;
    try {
        parsed = JSON.parse(candidate);
    } catch (firstError) {
        try {
            parsed = JSON.parse(repairQuote(repairContent(candidate.trim())));
        } catch (secondError) {
            return null;
        }
    }
    return parsed && parsed.name && parsed.content ? parsed : null;
}

function safeSetting(name, value) {
    if (!value || !SAFE_NAME.test(value)) {
        throw new Error(`invalid ${name}`);
    }
    return value;
}

async function generateStoryJson(prompt, deps = {}) {
    const env = deps.env || process.env;
    const http = deps.http || axios;
    const auth = deps.auth || defaultAuth();
    const log = deps.log || (() => {});

    try {
        const location = safeSetting('VERTEX_LOCATION', env.VERTEX_LOCATION || DEFAULT_LOCATION);
        const model = safeSetting('VERTEX_MODEL', env.VERTEX_MODEL || DEFAULT_MODEL);
        const project = safeSetting('VERTEX_PROJECT', env.VERTEX_PROJECT || await auth.getProjectId());

        // The global endpoint has no region prefix on its host.
        const host = location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;

        const token = await auth.getAccessToken();
        if (!token) {
            throw new Error('No Google access token available for Vertex AI');
        }

        const [systemText, metadata = ''] = prompt.split(METADATA_MARKER);
        const response = await http.post(
            `https://${host}/v1/projects/${project}/locations/${location}/publishers/google/models/${model}:generateContent`,
            {
                systemInstruction: { parts: [{ text: systemText }] },
                contents: [{ role: 'user', parts: [{ text: 'Generation Metadata:' + metadata }] }],
                generationConfig: {
                    maxOutputTokens: 8192,
                    responseMimeType: 'application/json',
                    responseSchema: RESPONSE_SCHEMA
                }
            },
            {
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                timeout: 60000
            }
        );

        const candidate = response.data && response.data.candidates && response.data.candidates[0];
        if (!candidate) {
            throw new Error('Invalid response from Vertex AI');
        }
        const parts = (candidate.content && candidate.content.parts) || [];
        const text = parts.map(part => part.text || '').join('');
        const story = parseStoryJson(text);
        if (story) {
            log(prompt, story);
            return story;
        }

        log(prompt, text);
        const reason = candidate.finishReason && candidate.finishReason !== 'STOP'
            ? ` (finish reason: ${candidate.finishReason})`
            : '';
        throw new Error(`Vertex AI did not return a valid story JSON payload${reason}`);
    } catch (error) {
        console.error('Vertex AI error:', error.message);
        log(prompt, null, error.message);
        throw error;
    }
}

module.exports = { generateStoryJson, parseStoryJson, DEFAULT_MODEL, DEFAULT_LOCATION };
