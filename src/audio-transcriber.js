import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const AUDIO_EXTENSIONS = new Set(['mp4', 'm4a', 'mp3', 'wav', 'ogg', 'webm']);
const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25MB (OpenAI Whisper limit)

/**
 * Extract audio files from a Slack message's files array.
 */
export function extractAudioFiles(files) {
  if (!files || !Array.isArray(files)) return [];
  return files.filter((f) => {
    const ext = (f.filetype || '').toLowerCase();
    const mime = (f.mimetype || '').toLowerCase();
    return (
      AUDIO_EXTENSIONS.has(ext) ||
      mime.startsWith('audio/') ||
      mime === 'video/mp4' // Slack voice messages use mp4 container
    );
  });
}

/**
 * Download a Slack file using the bot token.
 * Returns the local temp file path.
 */
async function downloadSlackFile(file, botToken) {
  const url = file.url_private_download || file.url_private;
  if (!url) throw new Error('No download URL for file');

  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`File too large: ${(file.size / 1024 / 1024).toFixed(1)}MB (max 25MB)`);
  }

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${botToken}` },
  });

  if (!response.ok) {
    throw new Error(`Failed to download file: ${response.status}`);
  }

  const ext = file.filetype || 'mp4';
  const tmpPath = path.join(os.tmpdir(), `claude-claw-audio-${Date.now()}.${ext}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(tmpPath, buffer);

  return tmpPath;
}

/**
 * Transcribe an audio file using OpenAI Whisper API.
 */
async function transcribeWithWhisper(filePath) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY not set — cannot transcribe audio');
  }

  const fileBuffer = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);

  const formData = new FormData();
  formData.append('file', new Blob([fileBuffer]), fileName);
  formData.append('model', 'whisper-1');
  formData.append('language', 'ko'); // Default to Korean

  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: formData,
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Whisper API error: ${response.status} ${err}`);
  }

  const result = await response.json();
  return result.text;
}

/**
 * Process audio files from a Slack message.
 * Downloads, transcribes, and returns the text.
 * Cleans up temp files after processing.
 */
export async function processAudioFiles(audioFiles, botToken) {
  const transcripts = [];

  for (const file of audioFiles) {
    let tmpPath = null;
    try {
      tmpPath = await downloadSlackFile(file, botToken);
      const text = await transcribeWithWhisper(tmpPath);
      if (text) {
        transcripts.push(text);
      }
    } catch (err) {
      console.error(`[audio] Failed to transcribe ${file.name}: ${err.message}`);
      transcripts.push(`[음성 메시지 트랜스크립션 실패: ${err.message}]`);
    } finally {
      // Cleanup temp file
      if (tmpPath && fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    }
  }

  return transcripts.join('\n\n');
}
