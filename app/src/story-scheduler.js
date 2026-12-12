const path = require('path');
const { generateStoryJson } = require('./story-model');
const { createStorage } = require('./storage');

// Pluggable persistence backend (filesystem by default, Firestore when
// STORAGE_BACKEND=firestore). All persistent state flows through this.
const storage = createStorage(process.env);

// Retained for backwards compatibility with anything importing the path.
const runtimeDataDir = path.resolve(__dirname, '../../runtime/data');
const currentStoryPath = path.join(runtimeDataDir, 'current-story.json');

// Logical storage keys — see storage.js for the per-backend mapping.
const CURRENT_STORY_KEY = 'current-story';
const storyArchiveKey = (storyDateKey) => `stories/${storyDateKey}`;

function getStoryDateKey(date = new Date()) {
    return date.toISOString().slice(0, 10);
}

function createEmptyCurrentResult() {
    return {
        response: 'No daily story has been generated yet',
        isProcessing: false,
        lastModified: null,
        error: null
    };
}

let currentResult = createEmptyCurrentResult();
let requestQueue = [];
let isCurrentlyProcessing = false;

function logRequest(prompt, response, error = null) {
    const entry = {
        timestamp: new Date().toISOString(),
        prompt: prompt || null,
        ...(error ? { error } : { response })
    };
    if (error) {
        console.error(JSON.stringify(entry));
    } else {
        console.log(JSON.stringify(entry));
    }
}

async function saveDailyStory(storyRecord) {
    await Promise.all([
        storage.write(CURRENT_STORY_KEY, storyRecord),
        storage.write(storyArchiveKey(storyRecord.storyDateKey), storyRecord)
    ]);
}

async function loadDailyStoryFromStorage(storyDateKey) {
    const key = storyDateKey ? storyArchiveKey(storyDateKey) : CURRENT_STORY_KEY;
    return storage.read(key, null);
}

function setCurrentResultFromStoryRecord(storyRecord) {
    currentResult = {
        response: storyRecord.story,
        isProcessing: false,
        lastModified: storyRecord.generatedAt,
        error: null,
        storyDateKey: storyRecord.storyDateKey,
        generatedAt: storyRecord.generatedAt
    };
    return currentResult;
}

function setCurrentResultError(message, internalError) {
    currentResult = {
        response: message,
        isProcessing: false,
        lastModified: new Date().toISOString(),
        error: internalError
    };
    return currentResult;
}

async function generateAndStoreDailyStory(options = {}) {
    if (isCurrentlyProcessing) {
        return new Promise((resolve, reject) => {
            requestQueue.push({ resolve, reject, options });
        });
    }

    isCurrentlyProcessing = true;
    currentResult = {
        ...currentResult,
        isProcessing: true,
        error: null
    };

    try {
        const basePrompt = (process.env.PROMPT_TEXT || '').trim();
        if (!basePrompt) {
            throw new Error('PROMPT_TEXT environment variable is not set');
        }

        const generationTimestamp = new Date();
        const generatedAt = generationTimestamp.toISOString();
        const storyDateKey = options.storyDateKey || generatedAt.slice(0, 10);
        const randomSeed = Math.random().toString(36).substring(2, 10);
        const uniqueId = Date.now() + Math.random();
        const randomNumber = Math.floor(Math.random() * 1000000);

        const prompt = `${basePrompt}

Generation Metadata:
- Story Date Key: ${storyDateKey}
- Generation ID: ${randomSeed}
- Timestamp: ${generatedAt}
- Unique Request ID: ${uniqueId}
- Random Seed: ${randomNumber}

CRITICAL INSTRUCTIONS:
1. Generate exactly one story for the provided story date key
2. Return valid JSON with name, title, content, and shareableQuote fields
3. The response must be suitable for saving as the daily featured story`;

        const storyPayload = await generateStoryJson(prompt, { log: logRequest });
        const storyRecord = {
            story: {
                name: storyPayload.name,
                title: storyPayload.title || '',
                content: storyPayload.content,
                shareableQuote: storyPayload.shareableQuote || ''
            },
            generatedAt,
            storyDateKey
        };

        await saveDailyStory(storyRecord);
        return setCurrentResultFromStoryRecord(storyRecord);
    } catch (error) {
        setCurrentResultError(
            'Error generating daily story',
            process.env.NODE_ENV === 'production' ? 'Processing failed' : error.message
        );
        throw error;
    } finally {
        isCurrentlyProcessing = false;
        if (requestQueue.length > 0) {
            const nextRequest = requestQueue.shift();
            generateAndStoreDailyStory(nextRequest.options)
                .then(nextRequest.resolve)
                .catch(nextRequest.reject);
        }
    }
}

async function ensureDailyStoryForDate(storyDateKey = getStoryDateKey()) {
    const storedStory = await loadDailyStoryFromStorage();
    if (storedStory && storedStory.storyDateKey === storyDateKey && storedStory.story) {
        return { storyRecord: storedStory, created: false };
    }

    await generateAndStoreDailyStory({ storyDateKey });
    const refreshedStory = await loadDailyStoryFromStorage();
    return { storyRecord: refreshedStory, created: true };
}

async function runDailyStoryJob(options = {}) {
    const storyDateKey = options.storyDateKey || getStoryDateKey();
    const { storyRecord, created } = await ensureDailyStoryForDate(storyDateKey);

    return {
        storyDateKey,
        storyCreated: created,
        storyRecord
    };
}

async function initializeCurrentStory() {
    try {
        const storedStory = await loadDailyStoryFromStorage();
        if (storedStory) {
            setCurrentResultFromStoryRecord(storedStory);
            console.log(`Loaded current daily story for ${storedStory.storyDateKey}`);
        } else {
            currentResult = createEmptyCurrentResult();
            console.log('No stored daily story found on startup');
        }
    } catch (error) {
        console.error('Failed to load stored daily story:', error.message);
        setCurrentResultError(
            'Stored daily story could not be loaded',
            process.env.NODE_ENV === 'production' ? 'Storage load failed' : error.message
        );
    }
}

module.exports = {
    createEmptyCurrentResult,
    currentStoryPath,
    getCurrentResult: () => currentResult,
    getStoryDateKey,
    loadDailyStoryFromStorage,
    setCurrentResultFromStoryRecord,
    setCurrentResultError,
    generateAndStoreDailyStory,
    ensureDailyStoryForDate,
    initializeCurrentStory,
    runDailyStoryJob
};
