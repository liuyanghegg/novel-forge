param(
  [Parameter(Mandatory = $true)]
  [string]$Source,
  [string]$Destination = ".cache/models/bge-small-zh-v1.5"
)

$ErrorActionPreference = "Stop"
$sourceDir = (Resolve-Path -LiteralPath $Source).Path
$destinationDir = [IO.Path]::GetFullPath((Join-Path (Get-Location) $Destination))
$workspace = [IO.Path]::GetFullPath((Get-Location))

if (-not $destinationDir.StartsWith($workspace, [StringComparison]::OrdinalIgnoreCase)) {
  throw "目标目录必须在当前项目内：$destinationDir"
}
$required = @("config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "vocab.txt")
foreach ($name in $required) {
  if (-not (Test-Path -LiteralPath (Join-Path $sourceDir $name))) {
    throw "缺少模型文件：$name"
  }
}
$modelFile = Join-Path $sourceDir "model.onnx"
$quantizedFile = Join-Path $sourceDir "onnx/model_quantized.onnx"
if (-not (Test-Path -LiteralPath $modelFile) -and -not (Test-Path -LiteralPath $quantizedFile)) {
  throw "缺少 model.onnx 或 onnx/model_quantized.onnx"
}

New-Item -ItemType Directory -Force -Path (Join-Path $destinationDir "onnx") | Out-Null
foreach ($name in $required) {
  Copy-Item -LiteralPath (Join-Path $sourceDir $name) -Destination $destinationDir -Force
}
if (Test-Path -LiteralPath $quantizedFile) {
  Copy-Item -LiteralPath $quantizedFile -Destination (Join-Path $destinationDir "onnx/model_quantized.onnx") -Force
} else {
  Copy-Item -LiteralPath $modelFile -Destination (Join-Path $destinationDir "onnx/model_quantized.onnx") -Force
}
Write-Output "Embedding model prepared: $destinationDir"
