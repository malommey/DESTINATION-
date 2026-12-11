const express = require('express');
const cors = require('cors');
const axios = require('axios');
const cheerio = require('cheerio');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// ==========================================
// IN-MEMORY DATABASE (For Demo Purposes)
// In production, replace this with Firebase
// ==========================================
const userCooldowns = {}; 

// ==========================================
// 1. FEDERATED SEARCH ROUTER
// ==========================================
app.get('/api/search', async (req, res) => {
    const { q, industry } = req.query;
    if (!q) return res.status(400).json({ error: "Search query required" });

    let results = [];

    try {
        switch (industry) {
            case 'tech':
                const ghRes = await axios.get(`https://api.github.com/search/users?q=${encodeURIComponent(q)}&per_page=10`, {
                    headers: { 'Accept': 'application/vnd.github.v3+json' }
                });
                results = ghRes.data.items.map(user => ({
                    name: user.login,
                    platform: "GitHub",
                    profileUrl: user.html_url,
                    avatar: user.avatar_url,
                    bio: "Developer on GitHub"
                }));
                break;

            case 'academics':
                const oaRes = await axios.get(`https://api.openalex.org/authors`, {
                    params: { search: q, per_page: 10 }
                });
                results = oaRes.data.results.map(author => ({
                    name: author.display_name,
                    platform: "OpenAlex",
                    profileUrl: author.id,
                    avatar: author.image_url || "https://via.placeholder.com/50?text=Scholar",
                    bio: `Works: ${author.works_count} | Cited by: ${author.cited_by_count}`
                }));
                break;

            case 'realestate':
                const osmRes = await axios.get(`https://nominatim.openstreetmap.org/search`, {
                    params: { q: q, format: 'json', limit: 10 },
                    headers: { 'User-Agent': 'DestinationApp/1.0' }
                });
                results = osmRes.data.map(place => ({
                    name: place.display_name.split(',')[0],
                    platform: "OpenStreetMap",
                    profileUrl: `https://www.openstreetmap.org/${place.osm_type}/${place.osm_id}`,
                    avatar: "https://via.placeholder.com/50?text=Map",
                    bio: place.display_name
                }));
                break;

            case 'wikidata':
                const wikiRes = await axios.get(`https://www.wikidata.org/w/api.php`, {
                    params: { action: 'wbsearchentities', search: q, language: 'en', format: 'json', limit: 10 }
                });
                results = wikiRes.data.search.map(entity => ({
                    name: entity.label,
                    platform: "Wikidata",
                    profileUrl: entity.concepturi,
                    avatar: "https://via.placeholder.com/50?text=Wiki",
                    bio: entity.description || "No description"
                }));
                break;

            case 'local':
                if (!process.env.GOOGLE_PLACES_API_KEY) throw new Error("Google Places API key is missing.");
                const gRes = await axios.get(`https://maps.googleapis.com/maps/api/place/textsearch/json`, {
                    params: { query: q, key: process.env.GOOGLE_PLACES_API_KEY }
                });
                if (gRes.data.status !== 'OK') throw new Error(gRes.data.error_message || "Google Places failed");
                results = gRes.data.results.map(place => ({
                    name: place.name,
                    platform: "Google Maps",
                    profileUrl: `https://www.google.com/maps/place/?q=place_id:${place.place_id}`,
                    avatar: "https://via.placeholder.com/50?text=Map",
                    bio: place.formatted_address
                }));
                break;

            default:
                return res.status(400).json({ error: "Industry not supported yet." });
        }

        res.json({ success: true, count: results.length, results });

    } catch (error) {
        console.error("Search Error:", error.message);
        res.status(500).json({ error: error.message || "Search failed." });
    }
});

// ==========================================
// 2. JIJI SCRAPER (For Traders)
// ==========================================
app.get('/api/search/jiji', async (req, res) => {
    const { q } = req.query;
    if (!q) return res.status(400).json({ error: "Search query required" });

    try {
        const jijiUrl = `https://jiji.ng/search?query=${encodeURIComponent(q)}`;
        
        const response = await axios.get(jijiUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept-Language': 'en-US,en;q=0.9'
            }
        });

        const $ = cheerio.load(response.data);
        const results = [];

        // Jiji's HTML structure (This may need updating if Jiji changes their code)
        $('.masonry-item').each((i, el) => {
            if (i >= 10) return;

            const title = $(el).find('.text-bold').text().trim();
            const price = $(el).find('.qa-advert-price').text().trim();
            const link = $(el).find('a').attr('href');

            if (title) {
                results.push({
                    name: title,
                    platform: "Jiji",
                    profileUrl: `https://jiji.ng${link}`,
                    avatar: "https://via.placeholder.com/50?text=Jiji",
                    bio: `Price: ${price}`
                });
            }
        });

        res.json({ success: true, count: results.length, results });

    } catch (error) {
        console.error("Jiji Scrape Error:", error.message);
        res.status(500).json({ error: "Jiji scraping failed. They might be blocking the request." });
    }
});

// ==========================================
// 3. LINKEDIN SAFE SCRAPER (With 15-min Cooldown)
// ==========================================
app.post('/api/search/linkedin', async (req, res) => {
    const { q, userCookie, userId } = req.body;
    
    if (!q || !userCookie || !userId) {
        return res.status(400).json({ error: "Missing query, cookie, or user ID." });
    }

    // 1. Check the Cooldown (15 minutes = 900,000 ms)
    const now = Date.now();
    const COOLDOWN_MS = 15 * 60 * 1000;
    
    if (userCooldowns[userId] && (now - userCooldowns[userId]) < COOLDOWN_MS) {
        const minutesLeft = Math.ceil((COOLDOWN_MS - (now - userCooldowns[userId])) / 60000);
        return res.status(429).json({ error: `Cooldown active. Please wait ${minutesLeft} minutes.` });
    }

    try {
        // 2. Perform the Scrape using the user's cookie
        const searchUrl = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;
        
        const response = await axios.get(searchUrl, {
            headers: {
                'Cookie': userCookie,
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept-Language': 'en-US,en;q=0.9'
            }
        });

        const $ = cheerio.load(response.data);
        const results = [];

        // Extract profile data (LinkedIn's classes change often, so we use broad selectors)
        $('.reusable-search__result-container').each((i, el) => {
            if (i >= 5) return; // Hard limit: 5 profiles per search

            const name = $(el).find('.entity-result__title-text').text().trim();
            const title = $(el).find('.entity-result__primary-subtitle').text().trim();
            const link = $(el).find('a').attr('href');

            if (name) {
                results.push({
                    name: name,
                    platform: "LinkedIn",
                    profileUrl: link,
                    avatar: "https://via.placeholder.com/50?text=LI",
                    bio: title
                });
            }
        });

        // 3. Update Cooldown Timestamp
        userCooldowns[userId] = now;

        res.json({ success: true, count: results.length, results });

    } catch (error) {
        console.error("LinkedIn Scrape Error:", error.message);
        // If LinkedIn blocks the cookie, we tell the user
        if (error.response && error.response.status === 999) {
            return res.status(403).json({ error: "LinkedIn blocked the request. Your cookie may be expired or you are rate-limited." });
        }
        res.status(500).json({ error: "LinkedIn scraping failed." });
    }
});

// --- 1. LINKEDIN OAUTH ROUTE ---
app.get('/api/auth/linkedin/callback', async (req, res) => {
    const { code } = req.query;
    if (!code) return res.status(400).send("No code provided.");

    try {
        // Exchange code for access token
        const tokenRes = await axios.post('https://www.linkedin.com/oauth/v2/accessToken', new URLSearchParams({
            grant_type: 'authorization_code',
            code: code,
            redirect_uri: 'https://destination-lxze.onrender.com/api/auth/linkedin/callback', // Must match your LinkedIn App settings
            client_id: process.env.LINKEDIN_CLIENT_ID,
            client_secret: process.env.LINKEDIN_CLIENT_SECRET
        }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });

        const accessToken = tokenRes.data.access_token;

        // Fetch user profile (OpenID Connect)
        const profileRes = await axios.get('https://api.linkedin.com/v2/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` }
        });

        // Save to Firebase
        const userData = {
            name: profileRes.data.name,
            email: profileRes.data.email,
            picture: profileRes.data.picture,
            platform: "LinkedIn",
            createdAt: new Date()
        };

        await db.collection('users').add(userData);
        
        // Redirect back to frontend with success
        res.redirect('https://your-netlify-site.netlify.app?login=success');

    } catch (error) {
        console.error("LinkedIn Auth Error:", error.message);
        res.status(500).send("LinkedIn Authentication Failed.");
    }
});


// --- 2. FACEBOOK OAUTH ROUTE ---
app.get('/api/auth/facebook/callback', async (req, res) => {
    const { code } = req.query;
    if (!code) return res.status(400).send("No code provided.");

    try {
        // 1. Exchange code for access token
        const tokenRes = await axios.get(`https://graph.facebook.com/v19.0/oauth/access_token`, {
            params: {
                client_id: process.env.FB_CLIENT_ID,
                redirect_uri: 'https://destination-lxze.onrender.com/api/auth/facebook/callback', // Must match your Facebook App settings
                client_secret: process.env.FB_CLIENT_SECRET,
                code: code
            }
        });

        const accessToken = tokenRes.data.access_token;

        // 2. Fetch user profile (Only basic info is allowed)
        const profileRes = await axios.get(`https://graph.facebook.com/me`, {
            params: {
                fields: 'id,name,email,picture',
                access_token: accessToken
            }
        });

        // Save to Firebase
        const userData = {
            name: profileRes.data.name,
            email: profileRes.data.email,
            picture: profileRes.data.picture.data.url,
            platform: "Facebook",
            createdAt: new Date()
        };

        await db.collection('users').add(userData);

        res.redirect('https://your-netlify-site.netlify.app?login=success');

    } catch (error) {
        console.error("Facebook Auth Error:", error.message);
        res.status(500).send("Facebook Authentication Failed.");
    }
});

// ==========================================
// 4. AI PITCH GENERATOR (Native Fetch)
// ==========================================
app.post('/api/generate-pitch', async (req, res) => {
    const { name, bio, targetAudience } = req.body;
    const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

    if (!GEMINI_API_KEY) return res.status(500).json({ error: "AI API key missing." });

    const prompt = `You are a polite B2B sales assistant.
    Write a short WhatsApp message (under 280 characters) to ${name}.
    Here is their bio: "${bio}".
    Our product helps: "${targetAudience}".
    Make it welcoming and firm. Do not sound like spam.`;

    try {
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${GEMINI_API_KEY}`;
        const response = await fetch(geminiUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }]
            })
        });

        const data = await response.json();
        if (data.error) throw new Error(data.error.message);

        const pitch = data.candidates[0].content.parts[0].text;
        res.json({ success: true, pitch });

    } catch (error) {
        console.error("AI Error:", error.message);
        res.status(500).json({ error: "Failed to generate pitch." });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Destination Engine running on port ${PORT}`));
