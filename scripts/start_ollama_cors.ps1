# Start Ollama with extension CORS permission enabled (CPU-safe, no GPU required)
$ErrorActionPreference = "Stop"

Write-Host "Starting Ollama with OLLAMA_ORIGINS='chrome-extension://*'..."
$env:OLLAMA_ORIGINS = "chrome-extension://*"

if (Get-Command ollama -ErrorAction SilentlyContinue) {
    Write-Host "Tip: If Ollama is already running in the Windows system tray, quit the tray app first so OLLAMA_ORIGINS takes effect."
    ollama serve
} else {
    Write-Error "Ollama CLI not found. Install Ollama from https://ollama.com/download and then run: ollama pull smollm2:1.7b"
    exit 1
}
