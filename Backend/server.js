const express = require('express');
const cors = require('cors');
// --- UPDATED IMPORTS FOR STEALTH ---
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
puppeteer.use(StealthPlugin());
// --- END STEALTH IMPORTS ---

const { getCuratedVideoIds } = require('./youtubeApi');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const PORT = 3000;
const MIN_WATCH_TIME_PER_VIDEO_MS = 60000;

// --- CRITICAL PERSISTENCE PATH ---
const USER_DATA_DIR = './user_profile';

// ----------------------------------------------------
// SOCKET.IO SETUP
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ["GET", "POST"]
    },
    transports: ['websocket']
});

// Middleware & Configuration
app.use((req, res, next) => {
    req.io = io;
    next();
});
app.use(cors({ origin: '*' }));
app.use(express.json());

// Helper function to emit logs
const emitLog = (socketId, message, type = 'status-in-progress') => {
    io.to(socketId).emit('log', { message, type });
};

// --- NEW STEALTH/HUMAN-LIKE FUNCTIONS ---

// Function to simulate random human scrolling
const randomScroll = async (page, log) => {
    log('Simulating human activity (random scroll)...');
    const scrollAmount = Math.floor(Math.random() * 500) + 200;
    await page.evaluate(amount => {
        window.scrollBy(0, amount);
    }, scrollAmount);
    const waitTime = Math.floor(Math.random() * 1500) + 1500;
    await new Promise(r => setTimeout(r, waitTime));
};

// Function to simulate random mouse movement (avoids bot detection)
const randomMouseJiggle = async (page, log) => {
    log('Simulating random mouse jiggle...', 'status-ready');
    // Moves the mouse to a random spot on the screen
    await page.mouse.move(
        Math.floor(Math.random() * 500),
        Math.floor(Math.random() * 500),
        { steps: 5 } // Makes the movement look smoother
    );
};


/**
 * Core automation logic
 */
async function runDetoxAutomation(topic, totalDurationSeconds, rawCookies, socketId) {
    let browser;
    let page;
    const log = (msg, type) => emitLog(socketId, msg, type);

    try {
        // --- 1. Validation & Cookie Parsing (No Change) ---
        log("Validating authentication data...");
        if (!rawCookies) {
            throw new Error("User authentication failed: Cookies were not provided.");
        }
        let cookies;
        try {
            cookies = JSON.parse(rawCookies);
        } catch (e) {
            throw new Error("User authentication failed: Cookies format is invalid JSON.");
        }

        // ... (Cookie Normalization remains here) ...
        cookies = cookies.map(cookie => {
            const newCookie = { ...cookie };
            delete newCookie.storeId;
            delete newCookie.id;
            if (newCookie.session) {
                delete newCookie.expirationDate;
            }
            if (newCookie.sameSite && typeof newCookie.sameSite === 'string') {
                const normalizedSameSite = newCookie.sameSite.toLowerCase();
                if (normalizedSameSite === 'no_restriction') {
                    newCookie.sameSite = 'None';
                } else if (normalizedSameSite !== 'strict' && normalizedSameSite !== 'lax' && normalizedSameSite !== 'none') {
                    delete newCookie.sameSite;
                }
            } else if (newCookie.sameSite === null || newCookie.sameSite === undefined) {
                delete newCookie.sameSite;
            }
            return newCookie;
        });
        // ... (End Cookie Normalization) ...

        log("Cookies parsed and normalized. Fetching video list...");

        // 2. Get Video List (No Change)
        const videoIds = await getCuratedVideoIds(topic);
        if (videoIds.length === 0) {
            throw new Error('Could not find relevant long-form videos for this topic. Try a different topic.');
        }
        log(`Found ${videoIds.length} videos. Initiating browser automation...`);

        // 3. Launch Persistent Browser
        browser = await puppeteer.launch({
            // **CRITICAL:** Use 'false' for the first successful login, then switch back to 'true'.
            headless: true,
            slowMo: 200, // Increased slowMo for highly human-like pauses
            userDataDir: USER_DATA_DIR, // CRITICAL: Persists session/login state
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-notifications', // Prevent unnecessary popups
            ],
        });
        page = await browser.newPage();

        await page.setUserAgent(
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        );

        // --- 4. Login via Cookies and Verify ---
        log('Applying user session cookies...');
        // Filter is removed; we rely on the normalized array containing both YT and Google cookies.
        await page.setCookie(...cookies);
        log('Cookies set. Navigating to YouTube to verify login...');

        await page.goto('https://www.youtube.com/', { waitUntil: 'networkidle0', timeout: 60000 });

        // --- STEALTH ACTION 1: WAIT & MOUSE JIGGLE ---
        await new Promise(r => setTimeout(r, 4000));
        await randomMouseJiggle(page, log);
        // --- END STEALTH ACTION 1 ---

        // Attempt to dismiss consent screen
        const consentSelector = 'button[aria-label*="Accept all"]';
        try {
            await page.waitForSelector(consentSelector, { timeout: 5000 });
            await page.click(consentSelector);
            log('Successfully clicked "Accept all" consent button.', 'status-ready');
            await page.waitForNavigation({ waitUntil: 'networkidle0', timeout: 10000 });
        } catch (e) {
            log('No primary consent popup detected or failed to click it.', 'status-ready');
        }

        // Check for a highly reliable logged-in element (e.g., YouTube Studio link)
        const studioLinkSelector = 'a[href*="/studio"]';
        const isLoggedIn = await page.$(studioLinkSelector);

        if (!isLoggedIn) {
            log("CRITICAL WARNING: Login verification failed. Session may be unstable or blocked.", 'status-error');
        } else {
            log("SUCCESS: YouTube Studio link found. Login confirmed.", 'status-success');
        }

        // --- 5. Loop and Watch Videos ---
        let watchedTimeMs = 0;
        const totalDurationMs = totalDurationSeconds * 1000;

        for (const [index, videoId] of videoIds.entries()) {

            if (watchedTimeMs >= totalDurationMs) {
                log("Total desired watch time reached. Exiting video loop.", 'status-success');
                break;
            }

            const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
            const remainingTimeMs = totalDurationMs - watchedTimeMs;

            const watchDurationMs = Math.min(MIN_WATCH_TIME_PER_VIDEO_MS, remainingTimeMs);
            const durationSeconds = (watchDurationMs / 1000).toFixed(1);

            const remainingSessionDisplay = ((remainingTimeMs - watchDurationMs) / 1000).toFixed(1);

            log(`Watching video ${index + 1}/${videoIds.length} for ${durationSeconds}s. (Session remaining: ${remainingSessionDisplay}s)`, 'status-in-progress');

            await page.goto(videoUrl, { waitUntil: 'networkidle0', timeout: 60000 });

            // STEALTH ACTION 2: Scroll before and after watch to mimic active user
            await randomScroll(page, log);

            // Wait (simulate watching)
            await new Promise(r => setTimeout(r, watchDurationMs));

            await randomScroll(page, log); // Scroll again after watching

            watchedTimeMs += watchDurationMs;
        }

        const finalMessage = `Detox session finished. Total time simulated: ${(watchedTimeMs / 1000).toFixed(1)} seconds.`;
        io.to(socketId).emit('detoxComplete', { success: true, message: finalMessage });

    } catch (error) {
        console.error('Puppeteer Automation Failed:', error);
        io.to(socketId).emit('detoxError', { message: error.message });
    } finally {
        if (browser) {
            // No cookie deletion here, as we want the session saved in USER_DATA_DIR for persistence.
            console.log('[Puppeteer] Browser closed. Profile saved for next session.');
            await browser.close();
        }
    }
}

// API Endpoint (No Change)
app.post('/detox/start', async (req, res) => {
    const { topic, duration, userCookies, socketId } = req.body;

    if (!topic || !userCookies || !socketId) {
        return res.status(400).json({ success: false, message: 'Missing required parameters (topic, cookies, or socket ID).' });
    }

    const validDuration = parseInt(duration) > 0 ? parseInt(duration) : 60;

    console.log(`API Request received (Socket ID: ${socketId}). Starting detox for topic "${topic}" for ${validDuration}s.`);

    res.status(200).json({ success: true, message: 'Process successfully initiated on the server.' });

    runDetoxAutomation(topic, validDuration, userCookies, socketId);
});

// Start Server (No Change)
server.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Detoxify Backend running on http://localhost:${PORT}`);
});