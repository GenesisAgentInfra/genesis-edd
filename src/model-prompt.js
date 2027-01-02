// Run-only interactive input. Launch a system dialog directly, never a project
// command or a terminal. The only consumer of its output is the local runner.
import childProcess from 'node:child_process';
import path from 'node:path';

function windowsDialog(hidden) {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
$form.Text = 'Genesis EDD - ${hidden ? 'Model API key' : 'Model configuration'}'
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
$key.UseSystemPasswordChar = $${hidden ? 'true' : 'false'}
$key.SetBounds(16, 149, 498, 24)
$ok = New-Object Windows.Forms.Button
$ok.Text = '${hidden ? 'Use for this run' : 'Next'}'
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
  if ($form.ShowDialog() -ne 'OK' -or $key.Text -cnotmatch '\\A[!-~]{1,${hidden ? 318 : 512}}\\z') { exit 2 }
  [Console]::Out.Write($key.Text)
} finally { $key.Clear(); $form.Dispose() }
`;
}

function dialog(message, platform, hidden) {
  if (platform === 'win32') {
    const root = process.env.SystemRoot;
    if (!root || !/^[a-z]:\\/i.test(root)) throw new Error('Windows system directory unavailable.');
    const cwd = path.win32.join(root, 'System32');
    return { program: path.win32.join(cwd, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', windowsDialog(hidden)],
      cwd, input: message, env: { SystemRoot: root, WINDIR: root, PATH: cwd } };
  }
  if (platform === 'darwin') {
    const script = `on run argv
      activate
      return text returned of (display dialog (item 1 of argv) with title "Genesis EDD - ${hidden ? 'Model API key' : 'Model configuration'}" default answer "" ${hidden ? 'with hidden answer' : ''} buttons {"Cancel", "${hidden ? 'Use for this run' : 'Next'}"} default button 2 cancel button 1)
    end run`;
    return { program: '/usr/bin/osascript', args: ['-e', script, message], cwd: '/', env: {} };
  }
  const env = {};
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'HOME']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { program: '/usr/bin/zenity', args: ['--entry', ...(hidden ? ['--hide-text'] : []),
    '--title=Genesis EDD - ' + (hidden ? 'Model API key' : 'Model configuration'), '--text=' + message], cwd: '/', env };
}

function entry(message, hidden) {
  const { program, args, ...options } = dialog(message, process.platform, hidden);
  const result = childProcess.spawnSync(program, args, { ...options, windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'], timeout: 300000, maxBuffer: 1024 });
  const data = result.stdout;
  const key = data?.at(-1) === 10 ? data.subarray(0, -1) : data;
  if (result.status !== 0 || !key?.length || key.length > (hidden ? 318 : 512) || key.some(byte => byte < 33 || byte > 126)) {
    data?.fill(0);
    throw new Error('Local model dialog cancelled, timed out, unavailable or invalid input. No run started. ' +
      (hidden ? '' : 'Repeat --plan-upload to reopen the public settings. ') +
      'Use an interactive desktop (Linux: zenity) or explicitly choose another source. Never send a key in chat.');
  }
  if (hidden) return key;
  const value = key.toString('ascii');
  data.fill(0);
  return value;
}

export function promptModelRoot(preview = false) {
  if (preview) return entry('1/2   Preview only. Enter the public HTTPS API root, including the API path.\nOmit /chat/completions, credentials and query parameters.\nThe preview shows this URL and the model. Never enter a key here.', false);
  return entry('1/3   OpenAI-compatible API root (public HTTPS, including the API path).\nUse a trusted provider. Omit /chat/completions, credentials and query parameters.\nThe URL and model will be recorded with the run. Enter the key only in step 3.', false);
}

export function promptModelName(preview = false) {
  if (preview) return entry('2/2   Preview only. Enter the exact model ID.\nThis step will not request a key or upload a job.', false);
  return entry('2/3   Model name for the selected endpoint.\nEnter the exact model ID. Enter the API key only in step 3.', false);
}

export function promptModelKey(access, cases, attempts) {
  return entry([`Protocol: ${access.provider}   API root: ${access.baseUrl ?? 'provider default'}`,
    ...(access.mapping?.name ? [`Model: ${access.mapping.name}`] : []),
    `Genesis Cloud: ${cases} case(s), ${attempts} total attempt(s). Provider charges may apply.`,
    'Confirm the destination above. Enter its dedicated API key for this run only. Cancel to stop before upload.'].join('\n'), true);
}
