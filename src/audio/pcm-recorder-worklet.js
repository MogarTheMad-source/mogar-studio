// Captures raw PCM from the microphone inside the Web Audio render thread.
// Capturing on the audio clock keeps overdubs aligned with backing tracks.
class PcmRecorderProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.channels = opts.channels === 2 ? 2 : 1;
    this.active = false;
    this.startFrame = 0;
    this.blockSize = 4096;
    this.writePos = 0;
    this.buffers = [];
    for (let c = 0; c < this.channels; c++) this.buffers.push(new Float32Array(this.blockSize));
    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'start') {
        this.startFrame = Math.max(0, Math.round(msg.startFrame || 0));
        this.active = true;
      } else if (msg.type === 'pause') {
        this.active = false;
        this.flush();
      } else if (msg.type === 'stop') {
        this.active = false;
        this.flush();
        this.port.postMessage({ type: 'stopped' });
      }
    };
  }

  flush() {
    if (this.writePos <= 0) return;
    const channels = [];
    for (let c = 0; c < this.channels; c++) channels.push(this.buffers[c].slice(0, this.writePos));
    this.port.postMessage({ type: 'data', channels }, channels.map((a) => a.buffer));
    this.writePos = 0;
  }

  process(inputs) {
    if (!this.active) return true;
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const frames = input[0].length;
    const blockStart = currentFrame;
    const blockEnd = currentFrame + frames;
    if (blockEnd <= this.startFrame) return true;
    const offset = blockStart < this.startFrame ? this.startFrame - blockStart : 0;
    const left = input[0];
    const right = this.channels === 2 ? input[1] || input[0] : null;

    for (let i = offset; i < frames; i++) {
      this.buffers[0][this.writePos] = left[i];
      if (this.channels === 2 && right) this.buffers[1][this.writePos] = right[i];
      this.writePos++;
      if (this.writePos >= this.blockSize) this.flush();
    }
    return true;
  }
}

registerProcessor('pcm-recorder', PcmRecorderProcessor);
