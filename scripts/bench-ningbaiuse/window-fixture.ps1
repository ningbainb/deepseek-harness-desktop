param([switch]$ActionBenchmark)
# A separate process owns only this disposable form. No user windows are enumerated.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -WarningAction SilentlyContinue -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
public class NingbaiuseFixture : System.Windows.Forms.Form {
    protected override bool ShowWithoutActivation { get { return true; } }
}
'@
$form = New-Object NingbaiuseFixture
$form.Text = 'ningbaiuse desktop observation fixture'
$form.Width = 470
$form.Height = 360
$form.ShowInTaskbar = $false
$list = New-Object System.Windows.Forms.FlowLayoutPanel
$list.Dock = 'Fill'
$list.AutoScroll = $true
$form.Controls.Add($list)
foreach ($area in @('Personal', 'Project')) {
    $box = New-Object System.Windows.Forms.GroupBox
    $box.Text = $area
    $box.Width = 194
    $box.Height = 75
    $button = New-Object System.Windows.Forms.Button
    $button.Text = 'Save'
    $button.Tag = $area
    $button.Add_Click({ param($sender,$eventData) $status.Text = 'Saved ' + $sender.Tag })
    $button.Location = New-Object System.Drawing.Point(8,25)
    $box.Controls.Add($button)
    $list.Controls.Add($box)
}
foreach ($i in 1..16) {
    $option = New-Object System.Windows.Forms.CheckBox
    $option.Text = "Reminder $i"
    $option.AutoSize = $true
    $list.Controls.Add($option)
}
$apply = New-Object System.Windows.Forms.Button
$apply.Text = 'Apply changes'
$apply.AutoSize = $true
$status = New-Object System.Windows.Forms.Label
$status.Text = 'Pending'
$status.AutoSize = $true
$apply.Add_Click({ $status.Text = 'Changes applied' })
$list.Controls.Add($apply)
$list.Controls.Add($status)
if ($ActionBenchmark) {
    $edit = New-Object System.Windows.Forms.TextBox
    $edit.AccessibleName = 'Display name'
    $notify = New-Object System.Windows.Forms.CheckBox
    $notify.Text = 'Notifications'
    $list.Controls.Add($edit)
    $list.Controls.Add($notify)
    $status.Text = 'Name empty; notifications off'
    $update = {
        $displayName = if ($edit.Text.Length) { $edit.Text } else { 'empty' }
        $notifications = if ($notify.Checked) { 'on' } else { 'off' }
        $status.Text = "Name $displayName; notifications $notifications"
    }
    $edit.Add_TextChanged($update)
    $notify.Add_CheckedChanged($update)
}
$form.Add_Shown({
    [Console]::Out.WriteLine((@{pid=$PID; window_id=$form.Handle.ToInt64()} | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
})
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = if ($ActionBenchmark) { 240000 } else { 60000 }
$timer.Add_Tick({ $form.Close() })
$timer.Start()
try { [System.Windows.Forms.Application]::Run($form) } finally { $timer.Dispose(); $form.Dispose() }
