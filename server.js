const express = require('express');
const cors = require('cors');
const axios = require('axios');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// ==========================================
// THE FEDERATED SEARCH ROUTER (PHASE 2)
// ==========================================
app.get('/api/search', async (req, res) => {
    const { q, industry } = req.query;
    if (!q) return res.status(400).json({ error: "Search query required" });

    let results = [];

    try {
        switch (industry) {
            // ... (keep your existing 'tech', 'food', 'realestate', 'b2b' cases) ...

            case 'academics':
                // --- FREE: OpenAlex API (Researchers & Academics) ---
                console.log("Searching OpenAlex for:", q);
                if (!process.env.OPENALEX_API_KEY) {
                    throw new Error("OpenAlex API key is missing. Add OPENALEX_API_KEY to Render.");
                }
                const oaRes = await axios.get(`https://api.openalex.org/authors`, {
                    params: {
                        search: q,
                        per_page: 10,
                        api_key: process.env.OPENALEX_API_KEY
                    }
                });
                results = oaRes.data.results.map(author => ({
                    name: author.display_name,
                    platform: "OpenAlex",
                    profileUrl: author.id,
                    avatar: "https://via.placeholder.com/50?text=Scholar",
                    bio: `Works: ${author.works_count} | Cited by: ${author.cited_by_count}`
                }));
                break;

            default:
                return res.status(400).json({ error: "Industry not supported yet." });
        }

        res.json({ success: true, count: results.length, results });

    } catch (error) {
        console.error("Search Error:", error.message);
        res.status(500).json({ error: error.message || "Search failed. Check server logs." });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Destination Federated Search running on port ${PORT}`));
