// Audio thread: forwards microphone samples to the page in ~21 ms blocks.
// Runs on the audio thread, so it keeps working when the window is in the background.
class ClapTap extends AudioWorkletProcessor {
    constructor() {
        super();
        this.buf = new Float32Array(1024);
        this.n = 0;
    }
    process(inputs) {
        const ch = inputs[0] && inputs[0][0];
        if (ch) {
            for (let i = 0; i < ch.length; i++) {
                this.buf[this.n++] = ch[i];
                if (this.n === this.buf.length) {
                    this.port.postMessage(this.buf.slice(0));
                    this.n = 0;
                }
            }
        }
        return true;
    }
}
registerProcessor("clap-tap", ClapTap);
