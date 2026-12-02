$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
try {
    $mail = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $file = Join-Path $env:LOCALAPPDATA 'OneHelp\gmail-app-password.txt'
    $secret = ConvertTo-SecureString ((Get-Content -LiteralPath $file -Raw).Trim())
    $client = [Net.Mail.SmtpClient]::new('smtp.gmail.com',587)
    $client.EnableSsl = $true
    $client.Timeout = 30000
    $password = [PSCredential]::new('OneHelp',$secret).GetNetworkCredential().Password -replace '\s',''
    $client.Credentials = [Net.NetworkCredential]::new($mail.sender,$password)
    $client.Send([string]$mail.sender,[string]$mail.to,[string]$mail.subject,[string]$mail.body)
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
} finally {
    if ($client) { $client.Dispose() }
    if ($secret) { $secret.Dispose() }
}
