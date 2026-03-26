# 🤖 Vinted Telegram Bot

A Telegram bot that creates listings on **Vinted IT** via browser automation (Puppeteer).

## How It Works

The bot doesn't use any Vinted API (none exist for regular users). Instead:

1. Launches a real Chromium browser on your machine
2. You log in manually once (session is saved)
3. You send photos, title, description, price, category via Telegram
4. The bot fills the form on Vinted simulating a real user
5. You verify and click "Publish" from the browser

The form is **never auto-submitted** for safety — you always have final control.

## Setup

### 1. Prerequisites

- Node.js >= 18
- A machine with a display (for first login) or VNC/remote desktop

### 2. Create the Telegram Bot

1. Open Telegram and search for `@BotFather`
2. Send `/newbot` and follow the instructions
3. Copy the token it returns

### 3. Find Your Telegram User ID

1. Search for `@userinfobot` on Telegram
2. Message it and it will return your user ID

### 4. Installation

```bash
git clone <this-repo>
cd vinted-bot
npm install

# Copy and configure .env
cp .env.example .env
nano .env   # add your token and user ID
```

### 5. First Run (with display)

```bash
# First time: run with HEADLESS=false to do the login
HEADLESS=false npm start
```

1. Send `/login` to the bot on Telegram
2. Chromium opens on your PC — log in to Vinted
3. Send `/status` to verify
4. Session is saved in `./browser-data/`

### 6. Production

After the first login you can run in headless mode:

```bash
HEADLESS=true npm start
```

Or with a process manager:

```bash
# With pm2
npm install -g pm2
pm2 start src/main.js --name vinted-bot
pm2 save
```

## Telegram Commands

| Command | Description |
|---------|-------------|
| `/start` | Show available commands |
| `/login` | Start the browser for login |
| `/status` | Check if you're logged in |
| `/new` | Create a new listing |
| `/done` | Done sending photos |
| `/screenshot` | Screenshot of current page |
| `/cancel` | Cancel current operation |
| `/close` | Close the browser |

## Listing Creation Flow

```
/new
  → Send photos (one or more)
  → /done
  → Send the title
  → Send the description
  → Send the price (e.g.: 25)
  → Send the category (e.g.: Donna > Abbigliamento > Top e magliette)
  → Confirm with "yes"
  → Bot fills the form
  → You click "Publish" from the browser
```

## Important Notes

- **Session**: Browser session is saved in `./browser-data/`. If you lose the login, run `/login` again
- **Rate limiting**: don't spam Vinted. The bot adds delays between actions, but use it calmly
- **DOM selectors**: Vinted can change the markup at any time. If the bot can't find a field, check the selectors in `src/browser.js`
- **Personal use only**: this bot is for your account. Don't use it for spam
- **Category**: if automatic category selection doesn't work, the bot will notify you and you can select it manually from the browser

## Project Structure

```
vinted-bot/
├── .env.example        # Config template
├── package.json
├── src/
│   ├── main.js         # Entry point (loads dotenv)
│   ├── index.js        # Telegram bot (conversation flow)
│   └── browser.js      # Puppeteer (browser automation)
└── browser-data/       # Browser session (auto-generated)
```

## Troubleshooting

**Bot can't find form fields**
→ Vinted may have changed the DOM. Use `/screenshot` to see the page and update selectors in `browser.js`

**Login expired**
→ Use `/login` to reopen the browser and log in again

**Error "No usable sandbox"**
→ On Linux without display: `sudo apt install chromium-browser xvfb` and run with `xvfb-run node src/main.js`

**Photos not uploading**
→ Make sure Telegram sends them as "photos" and not as "files". If you use "send as file" it won't work.
