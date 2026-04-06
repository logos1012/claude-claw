import 'dotenv/config';
import { App } from '@slack/bolt';
import { handleMessage, handleSlashClear, handleSlashStatus } from './slack-handler.js';
import { loadSessions } from './session-store.js';

// Load persisted sessions
loadSessions();

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  appToken: process.env.SLACK_APP_TOKEN,
  socketMode: true,
});

// Listen to all messages in channels the bot is invited to
app.event('message', handleMessage);
app.command('/claw-clear', handleSlashClear);
app.command('/claw-status', handleSlashStatus);

app.error(async (error) => {
  console.error('[claude-claw] Unhandled error:', error);
});

await app.start();
console.log('[claude-claw] Bot is running (Socket Mode)');
