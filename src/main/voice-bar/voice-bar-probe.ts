// Temporary, dependency-free probe contract shared with its sandboxed preload.
export const probeChannel = 'voice-bar-probe:pointer'
export type ProbeAction = 'drag' | 'press' | 'release' | 'cancel'

export const probeHtml = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>语音探针</title>
<style>
  body { margin:0; height:100vh; display:flex; align-items:center; gap:12px;
    border-radius:8px; background:#25282f; color:white; font:14px system-ui; user-select:none }
  #grip { cursor:grab; padding:0 14px; line-height:44px; font-size:20px; touch-action:none }
  #grip:active { cursor:grabbing }
  button { margin:0 10px 0 auto; border:0; padding:5px 14px; border-radius:5px;
    color:white; background:#405dc1; cursor:pointer; font:inherit }
</style>
<span id="grip" aria-label="拖动">⠿</span>语音探针<button>计数 0</button>`
