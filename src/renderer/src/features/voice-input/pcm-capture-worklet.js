// 语音输入采集：把麦克风音频按约 100 ms 打包成 Float32 帧发回主线程，同时给出电平。
// AudioContext 以 16 kHz 运行，浏览器负责重采样。
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(1600)
    this.length = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    let offset = 0
    while (offset < channel.length) {
      const take = Math.min(channel.length - offset, this.buffer.length - this.length)
      this.buffer.set(channel.subarray(offset, offset + take), this.length)
      this.length += take
      offset += take
      if (this.length === this.buffer.length) {
        const frame = this.buffer
        let sum = 0
        for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
        this.port.postMessage({ samples: frame, rms: Math.sqrt(sum / frame.length) }, [
          frame.buffer,
        ])
        this.buffer = new Float32Array(1600)
        this.length = 0
      }
    }
    return true
  }
}

registerProcessor('cclink-pcm-capture', PcmCaptureProcessor)
