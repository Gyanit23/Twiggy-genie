# Project kaise run karein (step by step, Hinglish)

## Step 1 — Node.js install
https://nodejs.org se Node.js 22 LTS (ya usse naya) install karo. Terminal (Windows: PowerShell) kholo:

```
node -v
```
`v22.13` ya usse bada aana chahiye.

## Step 2 — Zip kholo aur folder me jao
```
cd path/to/twiggy-genie
```
Tip: folder me `package.json` dikhna chahiye.

## Step 3 — Packages install
```
npm ci
```
Windows PowerShell me "running scripts is disabled" aaye to `npm.cmd ci` likho (aage bhi `npm.cmd`).

## Step 4 — (Optional) LLM key
Bina key ke bhi app poora chalta hai (offline rules planner). Real AI ke liye:
1. https://console.groq.com par key banao.
2. Zip me `.env` file pehle se hai. Kholne ke liye: `notepad .env` (na ho to `copy .env.example .env`).
3. `.env` me `LLM_API_KEY=` ke aage key paste karo. Ye file kabhi GitHub par mat daalna (`.gitignore` me pehle se hai).

## Step 5 — Server start
```
npm start
```
Dikhega: `Twiggy Genie: http://localhost:3000`. Ye terminal khula rehne do.

## Step 6 — Web app test
Browser me http://localhost:3000 kholo, **Sign up** karo (diet: Vegetarian, allergen: peanut, city: Bengaluru), phir likho:

| Type karo | Kya hona chahiye |
|---|---|
| `order something spicy under 300 that arrives in 30 minutes` | Tool calls, cart, preview |
| `make it two` | Quantity 2 (₹300 limit cross ho to saaf mana karega) |
| `order paneer butter masala` | Naya cart, preview |
| `swap the paneer for something less spicy` | Kam teekhi dish |
| `yes` | Order place, status har 20 second me chat me aayega |
| `something nice` (New chat ke baad, khali cart par) | Ek clarifying question |
| `my usual` | Pichla order dobara cart me |

Voice: 🎤 button (Chrome/Edge). Group order: cart me item ho tab **Start group order**, link doosri window me kholo.

## Step 7 — Tests aur Evals
Naya terminal, usi folder me:
```
npm test
npm run eval
```
`npm test` me `pass 16, fail 0` aana chahiye. Eval ka report `evals/results-rules.md` me banta hai.
LLM key `.env` me ho to `npm run eval` model se chalega aur `evals/results-llm.md` banega. Free tier me rate limit
ke kaaran time lag sakta hai. **Submit karne se pehle ye zaroor chalao aur numbers README me daalo.**

## Step 8 — MCP Inspector se test
Server chalta rahe. Naye terminal me token lo:
```
npm run token -- --diet veg --city Bengaluru
```
Phir:
```
npx @modelcontextprotocol/inspector
```
Browser me jo page khule usme: Transport = **Streamable HTTP**, URL = `http://localhost:3000/mcp`,
Authentication me Header `Authorization` = `Bearer tw_...` (aapka token). **Connect** → **Tools** → **List Tools** (8 tools).
Try: `add_to_cart` `{"dish_id":"D0001"}` → `preview_order` → `place_order` (confirmation_id paste karo) → `track_order`.

## Step 9 — Claude Desktop / Cursor
README ke "Connect an MCP client" section ka JSON paste karo.

## Step 10 — GitHub par daalo (public repo)
https://github.com/new par `twiggy-genie` naam ka **Public**, khali repo banao. Phir folder me:
```
git init
git add .
git commit -m "Twiggy Genie"
git branch -M main
git remote add origin https://github.com/Gyanit23/twiggy-genie.git
git push -u origin main
```

## Step 11 — Deploy (live link)
1. https://render.com par GitHub se login.
2. **New → Blueprint** → apna repo select karo (`render.yaml` apne aap padh lega).
3. `LLM_API_KEY` poochhe to daalo (ya khali chhod do).
4. Deploy ke baad `https://<aapka-app>.onrender.com/health` par `{"ok":true,...}` dikhna chahiye.
5. Us URL ko README ke top par likh do.

Note: free plan par restart hone par database reset ho jata hai aur pehli request slow hoti hai.

## Aam problems
| Error | Solution |
|---|---|
| `EADDRINUSE` | `.env` me `PORT=3001` |
| `No such built-in module: node:sqlite` | Node purana hai, 22.13+ lagao |
| Sab kuch reset karna | Server band karke `twiggy.db*` files delete karo |
| `401` | Token galat hai ya DB reset hua; naya token lo |
