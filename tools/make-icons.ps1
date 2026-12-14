Add-Type -AssemblyName System.Drawing

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

$size = 512
$bmp = New-Object System.Drawing.Bitmap($size, $size)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.Clear([System.Drawing.Color]::Transparent)

$bgPath = New-RoundedPath 0 0 512 512 116
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  (New-Object System.Drawing.Point(0, 0)),
  (New-Object System.Drawing.Point(512, 512)),
  [System.Drawing.Color]::FromArgb(255, 14, 165, 233),
  [System.Drawing.Color]::FromArgb(255, 99, 102, 241))
$g.FillPath($brush, $bgPath)

# 白色衬底圆角块，保证浅色/深色主题下都清晰
$card = New-RoundedPath 118 104 276 300 40
$cardBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(38, 255, 255, 255))
$g.FillPath($cardBrush, $card)

# 汉字「译」
$fmt = New-Object System.Drawing.StringFormat
$fmt.Alignment = [System.Drawing.StringAlignment]::Center
$fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
$font = New-Object System.Drawing.Font('Microsoft YaHei', 236, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$rect = New-Object System.Drawing.RectangleF(0, -6, 512, 512)
$g.DrawString('译', $font, [System.Drawing.Brushes]::White, $rect, $fmt)

$outDir = 'C:\Users\ASUS\Doubao\chats\2026-12-13\new-chat-1\LingoPick\icons'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$bmp.Save((Join-Path $outDir 'icon512.png'), [System.Drawing.Imaging.ImageFormat]::Png)

foreach ($s in 128, 48, 16) {
  $dst = New-Object System.Drawing.Bitmap($s, $s)
  $gd = [System.Drawing.Graphics]::FromImage($dst)
  $gd.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $gd.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $gd.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $gd.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $gd.Clear([System.Drawing.Color]::Transparent)
  $gd.DrawImage($bmp, (New-Object System.Drawing.Rectangle(0, 0, $s, $s)))
  $dst.Save((Join-Path $outDir "icon$s.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $gd.Dispose(); $dst.Dispose()
}

$g.Dispose(); $bmp.Dispose()
Get-ChildItem -LiteralPath $outDir | Select-Object Name, Length | Format-Table -AutoSize