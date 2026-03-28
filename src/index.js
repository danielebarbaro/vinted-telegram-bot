import { Telegraf, Markup } from 'telegraf';
import fs from 'fs';
import path from 'path';
import https from 'https';
import http from 'http';
import {
  launchBrowser,
  closeBrowser,
  openHomepage,
  takeScreenshot,
  createListing,
} from './browser.js';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ALLOWED_USER_ID = Number(process.env.ALLOWED_USER_ID);

if (!BOT_TOKEN) {
  console.error('❌ TELEGRAM_BOT_TOKEN mancante nel .env');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

// ---------------------------------------------------------------------------
// State management for conversation
// ---------------------------------------------------------------------------

// Each user has a "state" that tracks where they are in the flow
const userState = {};

function getState(userId) {
  if (!userState[userId]) {
    userState[userId] = { step: 'idle', listing: {} };
  }
  return userState[userId];
}

function resetState(userId) {
  userState[userId] = { step: 'idle', listing: {} };
}

// ---------------------------------------------------------------------------
// Middleware: only your user ID can use the bot
// ---------------------------------------------------------------------------

bot.use((ctx, next) => {
  if (ctx.from?.id !== ALLOWED_USER_ID) {
    return ctx.reply('⛔ You are not authorized.');
  }
  return next();
});

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

bot.command('start', (ctx) => {
  resetState(ctx.from.id);
  ctx.reply(
    '👋 Welcome! I\'m your bot for posting on Vinted IT.\n\n' +
      'Available commands:\n' +
      '/login — Open the browser on Vinted for login\n' +
      '/new — Create a new listing\n' +
      '/screenshot — Screenshot of current page\n' +
      '/cancel — Cancel current operation\n' +
      '/close — Close the browser'
  );
});

bot.command('login', async (ctx) => {
  try {
    await ctx.reply('🚀 Starting the browser...');
    await openHomepage();
    await ctx.reply(
      '🔐 The browser is open on the Vinted homepage.\n\n' +
        'Go to the PC where the bot is running and log in manually, ' +
        'then come back here and use /new to create a listing.'
    );
  } catch (err) {
    ctx.reply(`❌ Error: ${err.message}`);
  }
});


bot.command('screenshot', async (ctx) => {
  try {
    const screenshotPath = await takeScreenshot();
    await ctx.replyWithPhoto({ source: fs.createReadStream(screenshotPath) });
    fs.unlinkSync(screenshotPath);
  } catch (err) {
    ctx.reply(`❌ Error: ${err.message}`);
  }
});

bot.command('close', async (ctx) => {
  await closeBrowser();
  resetState(ctx.from.id);
  ctx.reply('🛑 Browser closed.');
});

bot.command('cancel', (ctx) => {
  resetState(ctx.from.id);
  ctx.reply('❌ Operation cancelled.');
});

// ---------------------------------------------------------------------------
// /new — Start the listing creation flow
// ---------------------------------------------------------------------------

bot.command('new', async (ctx) => {
  resetState(ctx.from.id);
  const state = getState(ctx.from.id);
  state.step = 'photos';
  state.listing = { photos: [] };

  ctx.reply(
    '📸 Let\'s start! Send me the photos of the item.\n\n' +
      'You can send multiple photos, one at a time or as an album.\n' +
      'When you\'re done, type /done'
  );
});

bot.command('done', (ctx) => {
  const state = getState(ctx.from.id);
  if (state.step !== 'photos') {
    return ctx.reply('❓ You\'re not uploading photos right now.');
  }

  if (state.listing.photos.length === 0) {
    return ctx.reply('⚠️ You need to send at least one photo. Send it now.');
  }

  state.step = 'title';
  ctx.reply(
    `✅ ${state.listing.photos.length} photo(s) received.\n\n` +
      '✏️ Now send me the **title** of the listing.'
  );
});

// ---------------------------------------------------------------------------
// Message handling based on step
// ---------------------------------------------------------------------------

// Photos
bot.on('photo', async (ctx) => {
  const state = getState(ctx.from.id);
  if (state.step !== 'photos') {
    return ctx.reply('❓ I\'m not expecting photos. Use /new to start.');
  }

  // Get the highest resolution photo
  const photos = ctx.message.photo;
  const bestPhoto = photos[photos.length - 1];
  const fileId = bestPhoto.file_id;

  try {
    // Download the file from Telegram
    const fileLink = await ctx.telegram.getFileLink(fileId);
    const localPath = `/tmp/vinted_photo_${Date.now()}_${state.listing.photos.length}.jpg`;
    await downloadFile(fileLink.href, localPath);

    state.listing.photos.push(localPath);
    ctx.reply(`📷 Photo ${state.listing.photos.length} received. Send more or type /done`);
  } catch (err) {
    ctx.reply(`❌ Error downloading photo: ${err.message}`);
  }
});

// Text messages — handled based on current step
bot.on('text', async (ctx) => {
  const state = getState(ctx.from.id);
  const text = ctx.message.text.trim();

  // Ignore commands (handled above)
  if (text.startsWith('/')) return;

  switch (state.step) {
    case 'title':
      state.listing.title = text;
      state.step = 'description';
      ctx.reply('📝 Now send me the **description** of the item.');
      break;

    case 'description':
      state.listing.description = text;
      state.step = 'price';
      ctx.reply('💰 How much does it cost? Send me the **price** (just the number, e.g.: 25).');
      break;

    case 'price': {
      const price = text.replace(',', '.').replace(/[^\d.]/g, '');
      if (!price || isNaN(Number(price))) {
        return ctx.reply('⚠️ Invalid price. Send just the number (e.g.: 25 or 12.50).');
      }
      state.listing.price = price;
      state.step = 'category';
      ctx.reply(
        '📂 Send me the **category** as a path separated by " > ".\n\n' +
          'Example: `Donna > Abbigliamento > Top e magliette`\n\n' +
          'If you don\'t know it, write the closest one and fix it from the browser.',
        { parse_mode: 'Markdown' }
      );
      break;
    }

    case 'category': {
      const categoryPath = text.split('>').map((s) => s.trim()).filter(Boolean);
      if (categoryPath.length === 0) {
        return ctx.reply('⚠️ Invalid format. Example: `Donna > Abbigliamento > Magliette`');
      }
      state.listing.categoryPath = categoryPath;
      state.step = 'confirm';

      const summary =
        '📋 **Listing summary:**\n\n' +
        `📸 Photos: ${state.listing.photos.length}\n` +
        `✏️ Title: ${state.listing.title}\n` +
        `📝 Description: ${state.listing.description}\n` +
        `💰 Price: €${state.listing.price}\n` +
        `📂 Category: ${categoryPath.join(' > ')}\n\n` +
        'All correct? Reply **yes** to publish or **no** to cancel.';

      ctx.reply(summary, { parse_mode: 'Markdown' });
      break;
    }

    case 'confirm': {
      const answer = text.toLowerCase();
      if (['yes', 'y', 'ok', 'sì', 'si'].includes(answer)) {
        ctx.reply('⏳ Publishing on Vinted... this will take a few seconds.');

        try {
          const result = await createListing({
            title: state.listing.title,
            description: state.listing.description,
            price: state.listing.price,
            categoryPath: state.listing.categoryPath,
            photosPaths: state.listing.photos,
          });

          if (result.success) {
            await ctx.reply('✅ Listing filled! Check the browser to verify.');
            if (result.screenshotPath) {
              await ctx.replyWithPhoto({ source: fs.createReadStream(result.screenshotPath) });
              fs.unlinkSync(result.screenshotPath);
            }
            ctx.reply(
              '⚠️ The form has been filled but **NOT submitted** automatically.\n' +
                'Go to the browser and click "Publish" to confirm.\n\n' +
                'Use /new for another listing.'
            );
          }
        } catch (err) {
          ctx.reply(`❌ Error during publishing: ${err.message}`);
          ctx.reply('Try /screenshot to see the browser state.');
        }

        resetState(ctx.from.id);
      } else if (['no', 'n', 'cancel'].includes(answer)) {
        resetState(ctx.from.id);
        ctx.reply('❌ Cancelled. Use /new to start over.');
      } else {
        ctx.reply('❓ Reply **yes** or **no**.');
      }
      break;
    }

    default:
      ctx.reply('❓ I didn\'t understand. Use /new to create a listing or /start for commands.');
  }
});

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(dest);
    proto
      .get(url, (response) => {
        // Segui eventuali redirect
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          return downloadFile(response.headers.location, dest).then(resolve).catch(reject);
        }
        response.pipe(file);
        file.on('finish', () => file.close(resolve));
      })
      .on('error', (err) => {
        fs.unlinkSync(dest);
        reject(err);
      });
  });
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

bot.launch().then(() => {
  console.log('🤖 Bot Telegram avviato!');
});

// Graceful shutdown
process.once('SIGINT', async () => {
  bot.stop('SIGINT');
  await closeBrowser();
});

process.once('SIGTERM', async () => {
  bot.stop('SIGTERM');
  await closeBrowser();
});

export default bot;
