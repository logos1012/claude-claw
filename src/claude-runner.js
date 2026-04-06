import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';

export class ClaudeRunner extends EventEmitter {
  constructor(sessionId, options = {}) {
    super();
    this.sessionId = sessionId;
    this.isNewSession = options.isNewSession ?? true;
    this.cwd = options.cwd || process.cwd();
    this.timeout = options.timeout || 300_000;
    this.proc = null;
    this.killed = false;
  }

  run(prompt) {
    return new Promise((resolve, reject) => {
      const args = [
        '-p',
        '--output-format', 'stream-json',
        '--verbose',
        '--permission-mode', process.env.CLAUDE_PERMISSION_MODE || 'auto',
      ];

      // Use faster model if configured
      const model = process.env.CLAUDE_MODEL;
      if (model) {
        args.push('--model', model);
      }

      if (this.isNewSession) {
        // First time: create a new session with this ID
        args.push('--session-id', this.sessionId);
      } else {
        // Subsequent times: resume the existing session
        args.push('--resume', this.sessionId);
      }

      this.proc = spawn('claude', args, {
        cwd: this.cwd,
        env: { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      // Send prompt via stdin
      this.proc.stdin.write(prompt);
      this.proc.stdin.end();

      // Timeout
      const timer = setTimeout(() => {
        this.killed = true;
        this.proc.kill('SIGTERM');
        setTimeout(() => {
          if (!this.proc.killed) this.proc.kill('SIGKILL');
        }, 5000);
        reject(new Error(`Timeout after ${this.timeout / 1000}s`));
      }, this.timeout);

      // Parse NDJSON from stdout
      const rl = readline.createInterface({ input: this.proc.stdout });
      let lastResult = null;

      rl.on('line', (line) => {
        if (!line.trim()) return;
        try {
          const event = JSON.parse(line);
          this._handleEvent(event);
          if (event.type === 'result') {
            lastResult = event;
          }
        } catch {
          // Skip unparseable lines
        }
      });

      // Collect stderr for error reporting
      let stderr = '';
      this.proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });

      this.proc.on('close', (code) => {
        clearTimeout(timer);
        rl.close();

        if (this.killed) return; // Already rejected by timeout

        if (code !== 0 && !lastResult) {
          reject(new Error(`Claude exited with code ${code}: ${stderr.slice(0, 500)}`));
          return;
        }

        resolve(lastResult || { result: '', is_error: false });
      });

      this.proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  _handleEvent(event) {
    switch (event.type) {
      case 'system':
        if (event.subtype === 'init') {
          this.emit('init', event);
        }
        break;

      case 'assistant':
        // Complete assistant message (after streaming)
        this.emit('assistant', event.message || event);
        // Extract tool uses from content blocks
        const content = event.message?.content || event.content || [];
        for (const block of content) {
          if (block.type === 'tool_use') {
            this.emit('tool-start', block.name, block.input);
          }
        }
        break;

      case 'user':
        // Tool results
        this.emit('tool-result', event);
        break;

      case 'result':
        this.emit('complete', event);
        break;

      default:
        // content_block_delta etc. from --include-partial-messages
        if (event.type === 'content_block_delta') {
          const delta = event.delta;
          if (delta?.type === 'text_delta' && delta.text) {
            this.emit('text-delta', delta.text);
          }
        } else if (event.type === 'content_block_start') {
          const block = event.content_block;
          if (block?.type === 'tool_use') {
            this.emit('tool-start', block.name);
          }
        }
        break;
    }
  }

  abort() {
    if (this.proc && !this.proc.killed) {
      this.killed = true;
      this.proc.kill('SIGTERM');
      setTimeout(() => {
        if (this.proc && !this.proc.killed) {
          this.proc.kill('SIGKILL');
        }
      }, 5000);
    }
  }
}
