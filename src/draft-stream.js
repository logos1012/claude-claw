const MAX_SLACK_LENGTH = 39_000; // Leave room for truncation message

export class DraftStream {
  constructor(client, channelId, options = {}) {
    this.client = client;
    this.channelId = channelId;
    this.updateInterval = options.updateInterval || 1500;
    this.messageTs = null;
    this.textBuffer = '';
    this.lastSentText = '';
    this.updateTimer = null;
    this.finished = false;
  }

  async start() {
    const result = await this.client.chat.postMessage({
      channel: this.channelId,
      text: ':hourglass_flowing_sand: Thinking...',
    });
    this.messageTs = result.ts;
    this.updateTimer = setInterval(() => this._flush(), this.updateInterval);
  }

  appendText(delta) {
    this.textBuffer += delta;
  }

  setToolUse(toolName) {
    this.textBuffer += `\n:wrench: _${toolName}_\n`;
  }

  setToolResult(summary) {
    if (summary) {
      const truncated = summary.length > 200 ? summary.slice(0, 200) + '...' : summary;
      this.textBuffer += `> ${truncated}\n\n`;
    }
  }

  async finish(finalText) {
    clearInterval(this.updateTimer);
    this.finished = true;

    let text = finalText || this.textBuffer;
    await this._update(text);
  }

  async finishWithError(errorText) {
    clearInterval(this.updateTimer);
    this.finished = true;
    await this._update(`:x: Error: ${errorText}`);
  }

  async _flush() {
    if (this.finished) return;
    if (this.textBuffer && this.textBuffer !== this.lastSentText) {
      await this._update(this.textBuffer);
    }
  }

  async _update(text) {
    if (!this.messageTs) return;

    let displayText = text;
    if (displayText.length > MAX_SLACK_LENGTH) {
      displayText = displayText.slice(0, MAX_SLACK_LENGTH) + '\n\n_(truncated)_';
    }

    try {
      await this.client.chat.update({
        channel: this.channelId,
        ts: this.messageTs,
        text: displayText,
      });
      this.lastSentText = text;
    } catch (err) {
      if (err.data?.error === 'ratelimited') {
        const retryAfter = parseInt(err.headers?.['retry-after'] || '2', 10);
        console.warn(`[draft-stream] Rate limited, retrying in ${retryAfter}s`);
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
      }
      // Other errors: silently skip this update cycle
    }
  }
}
