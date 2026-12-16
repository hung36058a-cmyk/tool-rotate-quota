$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Web.Extensions,System.Windows.Forms,UIAutomationClient,UIAutomationTypes
$assembly = [System.Reflection.Assembly]::LoadFrom((Resolve-Path data/QuotaWatch.build.exe).Path)
$shortcut = $assembly.GetType('Shortcut',$true)
$page = $shortcut.GetMethod('ChatPage',[Reflection.BindingFlags]'NonPublic,Static')
foreach ($url in 'https://claude.ai/new','https://claude.ai/chat/abc-123?src=test') {
  if (!$page.Invoke($null,@($url))) { throw 'Claude chat rejected' }
}
foreach ($url in 'https://claude.ai/settings','https://claude.ai/search','https://claude.ai/chat/','https://claude.ai.invalid/new','') {
  if ($page.Invoke($null,@($url))) { throw 'Unexpected editor accepted' }
}
$js = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$o = $js.Deserialize('{"threads":[{"id":"0123456789abcdef","count":1,"title":"Thử"}],"sources":["Alpha","Beta"],"locked":false}', $assembly.GetType('Shortcut+Options'))
$r = $js.Deserialize('{"draft":"nội dung","id":"0123456789abcdef","model":"demo","provider":"Alpha","outputId":"out-abc"}', $assembly.GetType('Shortcut+Result'))
if ($o.threads.Count -ne 1 -or $o.sources.Length -ne 2 -or $r.draft -ne "nội dung") { throw 'Native JSON mapping failed' }
$tag=$shortcut.GetField('Tag',[Reflection.BindingFlags]'NonPublic,Static').GetValue($null)
if ($tag.Match('[QR:0123456789abcdef] Alpha').Groups[1].Value -ne $r.id) {throw 'Tag mismatch'}
# Exercise the actual dialogs in this isolated test process. No desktop lookup or input injection.
$draft = [Activator]::CreateInstance($assembly.GetType('Shortcut+Draft'),$true)
$draft.prompt = 'Hoa Sen'
$flags = [Reflection.BindingFlags]'NonPublic,Static'
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$observed = @{}
$timer.Add_Tick({
  $form = [System.Windows.Forms.Application]::OpenForms[0]
  if (!$form) { return }
  try {
    foreach ($control in $form.Controls) {
      if ($control -is [System.Windows.Forms.ComboBox]) { $observed.newChat = $control.SelectedIndex -eq 0 }
      if ($control -is [System.Windows.Forms.CheckBox]) { $observed.manual = !$control.Checked -and !$control.Enabled }
      if ($control -is [System.Windows.Forms.TextBox]) {
        if ($control.Text -eq 'Hoa Sen') { $observed.draft = $true }
        if ($control.ReadOnly -and $control.Text -eq $r.draft) { $observed.summary = $true }
      }
    }
  } finally { $form.DialogResult = [System.Windows.Forms.DialogResult]::Cancel }
})
try {
  $timer.Start()
  $argsReview = [object[]]@($draft,$o,'',$false)
  if ($shortcut.GetMethod('Review',$flags).Invoke($null,$argsReview)) { throw 'Cancelled review sent data' }
  if (!$observed.newChat -or !$observed.manual -or !$observed.draft) { throw 'Unsafe review defaults' }
  $shortcut.GetMethod('ShowSummary',$flags).Invoke($null,@($r))
  if (!$observed.summary) { throw 'Missing copy fallback' }
} finally { $timer.Dispose() }
'Review and copy dialogs verified: fresh memory, manual delivery, original draft and cancellation.'
$handle = New-Object System.Windows.Forms.NativeWindow
$handle.CreateHandle((New-Object System.Windows.Forms.CreateParams))
$register = $shortcut.GetMethod('RegisterHotKey',[Reflection.BindingFlags]'NonPublic,Static')
$unregister = $shortcut.GetMethod('UnregisterHotKey',[Reflection.BindingFlags]'NonPublic,Static')
try {
  if (!$register.Invoke($null,@($handle.Handle,486,[uint32]0x4002,[uint32]0x0D))) {throw 'Conflict registering Ctrl+Enter in test desktop'}
  if (!$unregister.Invoke($null,@($handle.Handle,486))) {throw 'Unregister failed'}
} finally { $handle.DestroyHandle() }
'Native build verified: dependencies, JSON, QR marker and Ctrl+Enter registration/release on test desktop.'
