const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// ==========================================
// 1. INITIALIZE FIREBASE (Required for OAuth)
// ==========================================
let db;
try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    initializeApp({ credential: cert(serviceAccount) });
    db = getFirestore();
    console.log("Firebase connected successfully");
} catch (error) {
    console.log("Firebase Init Error: ", error.message);
}

// ==========================================
// 2. FEDERATED SEARCH ROUTER (Free & Legal)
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
// 3. LINKEDIN OAUTH ROUTE
// ==========================================
app.get('/api/auth/linkedin/callback', async (req, res) => {
    const { code } = req.query;
    if (!code) return res.status(400).send("No code provided.");

    try {
        const tokenRes = await axios.post('https://www.linkedin.com/oauth/v2/accessToken', new URLSearchParams({
            grant_type: 'authorization_code',
            code: code,
            redirect_uri: 'https://destination-lxze.onrender.com/api/auth/linkedin/callback',
            client_id: process.env.LINKEDIN_CLIENT_ID,
            client_secret: process.env.LINKEDIN_CLIENT_SECRET
        }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });

        const accessToken = tokenRes.data.access_token;

        const profileRes = await axios.get('https://api.linkedin.com/v2/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` }
        });

        const userData = {
            name: profileRes.data.name,
            email: profileRes.data.email,
            picture: profileRes.data.picture,
            platform: "LinkedIn",
            createdAt: new Date()
        };

        await db.collection('users').add(userData);
        
        res.redirect('https://your-netlify-site.netlify.app?login=success');

    } catch (error) {
        console.error("LinkedIn Auth Error:", error.message);
        res.status(500).send("LinkedIn Authentication Failed.");
    }
});

// ==========================================
// 4. FACEBOOK OAUTH ROUTE
// ==========================================
app.get('/api/auth/facebook/callback', async (req, res) => {
    const { code } = req.query;
    if (!code) return res.status(400).send("No code provided.");

    try {
        const tokenRes = await axios.get(`https://graph.facebook.com/v19.0/oauth/access_token`, {
            params: {
                client_id: process.env.FB_CLIENT_ID,
                redirect_uri: 'https://destination-lxze.onrender.com/api/auth/facebook/callback',
                client_secret: process.env.FB_CLIENT_SECRET,
                code: code
            }
        });

        const accessToken = tokenRes.data.access_token;

        const profileRes = await axios.get(`https://graph.facebook.com/me`, {
            params: {
                fields: 'id,name,email,picture',
                access_token: accessToken
            }
        });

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
// 5. AI PITCH GENERATOR (Native Fetch)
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

// ==========================================
// 6. START SERVER
// ==========================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Destination Engine running on port ${PORT}`));


const googleTrends = require('google-trends-api');

// ==========================================
// 7. GOOGLE TREND ANALYSIS (Free)
// ==========================================
app.get('/api/trends', async (req, res) => {
    const { keyword } = req.query;
    if (!keyword) return res.status(400).json({ error: "Keyword required" });

    try {
        const results = await googleTrends.interestOverTime({
            keyword: keyword,
            startTime: new Date(Date.now() - (30 * 24 * 60 * 60 * 1000)), // Last 30 days
            geo: 'NG' // Focus on Nigeria
        });

        const data = JSON.parse(results);
        const timeline = data.default.timelineData;
        
        // Check the growth (Compare last week to the week before)
        const lastPoint = timeline[timeline.length - 1].value[0];
        const previousPoint = timeline[timeline.length - 7].value[0]; // 7 days ago
        
        const growth = previousPoint === 0 ? 100 : ((lastPoint - previousPoint) / previousPoint) * 100;

        res.json({ 
            success: true, 
            keyword: keyword,
            currentInterest: lastPoint,
            growthPercentage: growth.toFixed(0),
            isTrending: growth > 20 // If it grew more than 20%, it is a trend
        });

    } catch (error) {
        console.error("Trend Error:", error.message);
        res.status(500).json({ error: "Failed to fetch trends." });
    }
});
 const PORT = process.env.PORT || 3000; line:

