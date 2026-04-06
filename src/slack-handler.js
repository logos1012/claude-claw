import { ClaudeRunner } from './claude-runner.js';
import { DraftStream } from './draft-stream.js';
import { getSession, markSessionStarted, resetSession } from './session-store.js';
import { extractAudioFiles, processAudioFiles } from './audio-transcriber.js';

// Per-channel state
const channelState = new Map();

// Event deduplication
const recentEvents = new Set();
const DEDUP_TTL_MS = 30_000;

function getState(channelId) {
  if (!channelState.has(channelId)) {
    channelState.set(channelId, {
      locked: false,
      queue: [],
      debounceTimer: null,
      debounceBuffer: [],
      lastTriggerTs: null,
      runner: null,
    });
  }
  return channelState.get(channelId);
}

export async function handleMessage({ event, client, context }) {
  // Ignore bot messages (including our own), message edits, and system subtypes
  if (event.bot_id || event.subtype) return;

  // Deduplicate retried events from Slack
  const eventKey = `${event.channel}:${event.ts}`;
  if (recentEvents.has(eventKey)) return;
  recentEvents.add(eventKey);
  setTimeout(() => recentEvents.delete(eventKey), DEDUP_TTL_MS);

  console.log(`[slack] message from ${event.user} in ${event.channel}: ${(event.text || '').slice(0, 50)}`);

  const channelId = event.channel;
  let text = (event.text || '').replace(/<@[A-Z0-9]+>\s*/g, '').trim();
  const userTs = event.ts;

  // Handle audio/voice messages
  const audioFiles = extractAudioFiles(event.files);
  if (audioFiles.length > 0) {
    await client.reactions.add({ channel: channelId, name: 'studio_microphone', timestamp: userTs }).catch(() => {});

    const transcript = await processAudioFiles(audioFiles, process.env.SLACK_BOT_TOKEN);
    if (transcript) {
      // Combine text message (if any) with transcript
      text = text
        ? `${text}\n\n[음성 메시지 내용]\n${transcript}`
        : transcript;
    }
  }

  // Commands
  if (text === '/clear') {
    const newId = resetSession(channelId);
    await client.reactions.add({ channel: channelId, name: 'recycle', timestamp: userTs }).catch(() => {});
    await client.chat.postMessage({ channel: channelId, text: ':recycle: Session cleared. Starting fresh.' });
    return;
  }

  if (text === '/status') {
    const state = getState(channelId);
    const status = state.locked ? ':hourglass: Claude is running...' : ':white_check_mark: Ready';
    const queued = state.queue.length;
    await client.chat.postMessage({
      channel: channelId,
      text: `${status}${queued > 0 ? ` (${queued} queued)` : ''}`,
    });
    return;
  }

  if (!text) return;

  const state = getState(channelId);

  // If Claude is running, queue the message
  if (state.locked) {
    state.queue.push(text);
    await client.reactions.add({ channel: channelId, name: 'inbox_tray', timestamp: userTs }).catch(() => {});
    return;
  }

  // Debounce: collect messages for a short window
  state.debounceBuffer.push(text);
  state.lastTriggerTs = userTs;

  if (state.debounceTimer) {
    clearTimeout(state.debounceTimer);
  }

  const debounceMs = parseInt(process.env.DEBOUNCE_MS) || 500;
  state.debounceTimer = setTimeout(() => {
    executeRun(channelId, state.lastTriggerTs, client);
  }, debounceMs);
}

// Slash command: /clear
export async function handleSlashClear({ command, ack, client }) {
  await ack();
  const channelId = command.channel_id;
  resetSession(channelId);
  await client.chat.postMessage({
    channel: channelId,
    text: ':recycle: Session cleared. Starting fresh.',
  });
}

// Slash command: /status
export async function handleSlashStatus({ command, ack, client }) {
  await ack();
  const channelId = command.channel_id;
  const state = getState(channelId);
  const status = state.locked ? ':hourglass: Claude is running...' : ':white_check_mark: Ready';
  const queued = state.queue.length;
  await client.chat.postMessage({
    channel: channelId,
    text: `${status}${queued > 0 ? ` (${queued} queued)` : ''}`,
  });
}

async function executeRun(channelId, triggerTs, client) {
  const state = getState(channelId);
  state.locked = true;

  const prompt = state.debounceBuffer.join('\n\n');
  state.debounceBuffer = [];
  state.debounceTimer = null;

  // Add hourglass reaction
  await client.reactions.add({
    channel: channelId,
    name: 'hourglass_flowing_sand',
    timestamp: triggerTs,
  }).catch(() => {});

  const session = getSession(channelId);
  const runner = new ClaudeRunner(session.id, {
    isNewSession: session.isNew,
    cwd: process.env.CLAUDE_CWD || process.cwd(),
    timeout: parseInt(process.env.CLAUDE_TIMEOUT_MS) || 300_000,
  });
  state.runner = runner;

  const draft = new DraftStream(client, channelId, {
    updateInterval: parseInt(process.env.UPDATE_INTERVAL_MS) || 1500,
  });

  try {
    await draft.start();

    runner.on('text-delta', (text) => draft.appendText(text));
    runner.on('tool-start', (toolName) => draft.setToolUse(toolName));
    runner.on('tool-result', (event) => {
      const content = event.message?.content || event.content || [];
      for (const block of content) {
        if (block.type === 'tool_result' && typeof block.content === 'string') {
          draft.setToolResult(block.content);
        }
      }
    });

    const result = await runner.run(prompt);

    // Mark session as started so next time we resume instead of create
    markSessionStarted(channelId);

    // Update reactions
    await client.reactions.remove({
      channel: channelId,
      name: 'hourglass_flowing_sand',
      timestamp: triggerTs,
    }).catch(() => {});
    await client.reactions.add({
      channel: channelId,
      name: 'white_check_mark',
      timestamp: triggerTs,
    }).catch(() => {});

    // Finalize the draft stream
    const finalText = result.result || draft.textBuffer;

    await draft.finish(finalText);

  } catch (err) {
    await client.reactions.remove({
      channel: channelId,
      name: 'hourglass_flowing_sand',
      timestamp: triggerTs,
    }).catch(() => {});
    await client.reactions.add({
      channel: channelId,
      name: 'x',
      timestamp: triggerTs,
    }).catch(() => {});

    await draft.finishWithError(err.message);
  } finally {
    state.runner = null;
    state.locked = false;

    // Process queued messages
    if (state.queue.length > 0) {
      const queuedPrompt = state.queue.join('\n\n');
      state.queue = [];
      state.debounceBuffer = [queuedPrompt];
      setTimeout(() => executeRun(channelId, triggerTs, client), 100);
    }
  }
}
