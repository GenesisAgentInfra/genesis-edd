// Run-only interactive input. Launch a system dialog directly, never a project
// command or a terminal. The only consumer of its output is the local runner.
import childProcess from 'node:child_process';
import path from 'node:path';

const windowsDialog = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
$form.Text = 'Genesis EDD - Model API key'
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.ClientSize = New-Object Drawing.Size(530, 231)
$label = New-Object Windows.Forms.TextBox
$label.Multiline = $true
$label.ReadOnly = $true
$label.TabStop = $false
$label.ScrollBars = 'Vertical'
$label.SetBounds(16, 14, 498, 122)
$label.Text = [Console]::In.ReadToEnd().Replace("\`n", "\`r\`n")
$key = New-Object Windows.Forms.TextBox
$key.UseSystemPasswordChar = $true
$key.SetBounds(16, 149, 498, 24)
$ok = New-Object Windows.Forms.Button
$ok.Text = 'Use for this run'
$ok.SetBounds(272, 185, 132, 30)
$ok.DialogResult = 'OK'
$cancel = New-Object Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.SetBounds(414, 185, 100, 30)
$cancel.DialogResult = 'Cancel'
$form.Controls.AddRange(@($label,$key,$ok,$cancel))
$form.AcceptButton = $ok
$form.CancelButton = $cancel
$form.ActiveControl = $key
try {
  if ($form.ShowDialog() -ne 'OK' -or $key.Text -cnotmatch '\\A[!-~]{1,318}\\z') { exit 2 }
  [Console]::Out.Write($key.Text)
} finally { $key.Clear(); $form.Dispose() }
`;

function dialog(message, platform) {
  if (platform === 'win32') {
    const root = process.env.SystemRoot;
    if (!root || !/^[a-z]:\\/i.test(root)) throw new Error('Windows system directory unavailable.');
    const cwd = path.win32.join(root, 'System32');
    return { program: path.win32.join(cwd, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', windowsDialog],
      cwd, input: message, env: { SystemRoot: root, WINDIR: root, PATH: cwd } };
  }
  if (platform === 'darwin') {
    const script = `on run argv
      activate
      return text returned of (display dialog (item 1 of argv) with title "Genesis EDD - Model API key" default answer "" with hidden answer buttons {"Cancel", "Use for this run"} default button 2 cancel button 1)
    end run`;
    return { program: '/usr/bin/osascript', args: ['-e', script, message], cwd: '/', env: {} };
  }
  const env = {};
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'HOME']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { program: '/usr/bin/zenity', args: ['--entry', '--hide-text', '--title=Genesis EDD - Model API key', '--text=' + message], cwd: '/', env };
}

export function promptModelKey(access, cases, attempts) {
  const message = [`Provider: ${access.provider}   API root: ${access.baseUrl ?? 'provider default'}`,
    ...(access.mapping?.name ? [`Model: ${access.mapping.name}`] : []),
    `Genesis Cloud: ${cases} case(s), ${attempts} total attempt(s). Provider charges may apply.`,
    'Enter a dedicated API key. Used for this run only, not saved.'].join('\n');
  const { program, args, ...options } = dialog(message, process.platform);
  const result = childProcess.spawnSync(program, args, { ...options, windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'], timeout: 300000, maxBuffer: 1024 });
  const data = result.stdout;
  const key = data?.at(-1) === 10 ? data.subarray(0, -1) : data;
  if (result.status !== 0 || !key?.length || key.length > 318 || key.some(byte => byte < 33 || byte > 126)) {
    data?.fill(0);
    throw new Error('Local model dialog cancelled, unavailable or invalid key. No run started. Use an interactive desktop (Linux: zenity) or explicitly choose another source. Never send a key in chat.');
  }
  return key;
}
