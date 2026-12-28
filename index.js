import { existsSync } from 'node:fs';
import { Bot } from '@imvu/bot';
import { loginClient } from './src/client.js';
import { registerCommands } from './src/commands/index.js';
import { registerEvents } from './src/events.js';
import { getController, joinRoom, diagnoseRadio, setSharedStreamer } from './src/room.js';
import { IcecastStreamer, isIcecastConfigured, getIcecastConfig } from './src/music/icecast.js';

// Muat file .env kalau ada (Node 22: process.loadEnvFile). Env dari panel tidak ditimpa.
try {
  if (existsSync('.env')) process.loadEnvFile('.env');
} catch (error) {
  console.warn('Could not load .env:', error.message);
}

const username = (process.env.IMVU_USERNAME || '').trim();
const password = process.env.IMVU_PASSWORD || '';
const roomId = (process.env.IMVU_ROOM_ID || '').trim();
const prefix = process.env.COMMAND_PREFIX || '!';
const admins = (process.env.BOT_ADMINS || '')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);
const welcomeMessage = process.env.WELCOME_MESSAGE ?? '';

if (!username || !roomId) {
  console.error('Set IMVU_USERNAME, IMVU_PASSWORD and IMVU_ROOM_ID (env panel or .env file).');
  process.exit(1);
}

// Mulai source streamer MyRadioStream / Icecast sebelum masuk room.
let streamer = null;
if (isIcecastConfigured()) {
  const cfg = getIcecastConfig();
  streamer = new IcecastStreamer(cfg);
  setSharedStreamer(streamer);
  console.log(`MyRadioStream HTTPS link for IMVU room radio: ${cfg.listenUrl}`);
  try {
    await streamer.start();
  } catch (error) {
    console.warn(`Initial Icecast start failed: ${error.message}`);
  }
} else {
  console.warn(
    'MyRadioStream/Icecast is not set up: set ICECAST_HOST, ICECAST_PORT, and ICECAST_PASSWORD to enable YouTube (!play <title/url> and !search).'
  );
}

let client;
try {
  client = await loginClient({
    username,
    password,
    twoFactorCode: (process.env.IMVU_TWO_FACTOR_CODE || '').trim() || undefined,
  });
  console.log(`Logged in as ${client.account.username}.`);
} catch (error) {
  console.error('Login failed:', error?.message || error);
  streamer?.destroy();
  process.exit(1);
}

const bot = new Bot({ client, prefix, admins, ims: false });
registerCommands(bot, getController);
registerEvents(bot, { welcomeMessage });

try {
  const botRoom = await joinRoom(bot, roomId);
  const controller = await getController(botRoom);
  if (controller) {
    if (streamer) {
      await controller.ensureRoomRadio().catch((error) => {
        console.warn(`Could not auto-set IMVU room radio URL: ${error.message}`);
      });
    }
    console.log(
      `Radio ready for room "${botRoom.name}". Station: ${controller.radio.stationUrl || '(none)'} (${controller.radio.status}).`
    );
  } else {
    const detail = await diagnoseRadio(botRoom);
    console.warn(
      `Room "${botRoom.name}" has no radio (${detail}). Add ${streamer?.listenUrl || 'your MyRadioStream HTTPS link'} in the room settings in IMVU; the bot will pick it up on the next command.`
    );
  }
} catch (error) {
  console.error(`Could not join room ${roomId}:`, error?.message || error);
  streamer?.destroy();
  process.exit(1);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    streamer?.destroy();
    void bot.stop().then(() => process.exit(0));
  });
}

process.on('unhandledRejection', (error) => {
  console.error('Unhandled rejection:', error);
});
