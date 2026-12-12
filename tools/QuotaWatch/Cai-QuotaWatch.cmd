@echo off
setlocal
cd /d "%~dp0"
set "dest=%LOCALAPPDATA%\ClaudeQuotaWatch"
if not exist "%USERPROFILE%\.gemini\antigravity\scratch\ai-quota-router\src\server.mjs" goto missing
if not exist "%dest%" mkdir "%dest%"
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop';$file=Join-Path $env:dest 'QuotaWatch.cs';$src=[IO.File]::ReadAllText((Join-Path $pwd 'Cai-QuotaWatch.cmd'));[IO.File]::WriteAllText($file,$src.Substring($src.IndexOf('using System;'+[char]13+[char]10+'using System.IO;')),[Text.Encoding]::UTF8)"
if errorlevel 1 goto fail
"%windir%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /codepage:65001 /r:System.Web.Extensions.dll /out:"%dest%\QuotaWatch.exe" "%dest%\QuotaWatch.cs"
if errorlevel 1 goto fail
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop';$w=New-Object -ComObject WScript.Shell;$l=$w.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Claude Quota Watch.lnk'));$l.TargetPath=Join-Path $env:dest 'QuotaWatch.exe';$l.WorkingDirectory=$env:dest;$l.Save()"
if errorlevel 1 goto fail
start "" "%dest%\QuotaWatch.exe"
exit /b 0
:missing
echo Khong tim thay ai-quota-router tren may nay.
pause
exit /b 1
:fail
echo Cai dat that bai. Neu Quota Watch dang chay, hay thoat tu khay he thong.
pause
exit /b 1

using System;
using System.IO;
using System.Drawing;
using System.Diagnostics;
using System.Linq;
using System.Net;
using System.Windows.Forms;
using System.Threading;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using D=System.Collections.Generic.Dictionary<string,object>;

class Watch:Form {
 const string url="http://127.0.0.1:8787";
 static string root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),@".gemini\antigravity\scratch\ai-quota-router");
 static string startup=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup),"Claude Quota Watch.lnk");
 static string Get(D d,string k){return d!=null && d.ContainsKey(k)?Convert.ToString(d[k]):"";}
 static string NameOf(D d){
  string s=Get(d,"activeProviderName");
  string m=Get(d,"activeModel");
  return (s==""?"Chưa rõ nhà cung cấp":s)+(m==""?"":"  ·  "+m);
 }
 static string Line(D d){
  switch(Get(d,"status")){
   case "claude_main":return "Router đề nghị dùng Claude chính";
   case "completed":return "Đã trả lời  ·  "+NameOf(d);
   case "failed":return "Lỗi  ·  "+NameOf(d);
   default:return "Đang gọi  ·  "+NameOf(d);
  }
 }
 static string Source(D d){
  string s=Get(d,"source");
  return s.StartsWith("mcp")?"MCP":s.StartsWith("dashboard")?"Dashboard":s=="proxy-anthropic"?"Proxy Anthropic":s=="proxy-openai"?"Proxy OpenAI":"Router";
 }
 Label head,detail,note;
 NotifyIcon tray=new NotifyIcon();
 System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();
 Dictionary<string,string> active=new Dictionary<string,string>();
 Queue<string> recent=new Queue<string>();
 DateTime until, retry;
 bool running, visibleClaude, hidden, closing;
 volatile bool connected,stop;
 string idle="Đang chờ yêu cầu qua router";
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 protected override bool ShowWithoutActivation {get{return true;}}
 Label Add(string s,int y,int h,int size,Color color){
  Label l=new Label{Text=s,ForeColor=color,Font=new Font("Segoe UI",size),AutoEllipsis=true,UseMnemonic=false};
  l.SetBounds(18,y,382,h);Controls.Add(l);return l;
 }
 void Pop(){
  var box=Screen.FromPoint(Cursor.Position).WorkingArea;
  Location=new Point(box.Right-Width-14,box.Top+22);
  if(!Visible)Show();
 }
 Watch(){
  Text="Claude  /  Quota Watch";StartPosition=FormStartPosition.Manual;TopMost=true;
  FormBorderStyle=FormBorderStyle.FixedToolWindow;ShowInTaskbar=false;
  ClientSize=new Size(420,248);BackColor=Color.FromArgb(19,29,43);
  head=Add("ROUTER   /   Đang kết nối",14,24,10,Color.Turquoise);
  detail=Add("Chưa ghi nhận yêu cầu",44,82,12,Color.White);
  note=Add("Chat trực tiếp có thể dùng quota Claude chính, kể cả khi gọi MCP. Bảng chỉ thấy tác vụ qua router.",132,58,10,Color.Wheat);
  Button b=new Button{Text="Mở dashboard",BackColor=Color.Turquoise,FlatStyle=FlatStyle.Flat};
  b.SetBounds(18,200,180,32);b.Click+=(s,e)=>Process.Start(url);Controls.Add(b);
  Button h=new Button{Text="Ẩn đến lượt tiếp",ForeColor=Color.White,FlatStyle=FlatStyle.Flat};
  h.SetBounds(212,200,185,32);h.Click+=(s,e)=>Dismiss();Controls.Add(h);
  tray.Icon=SystemIcons.Information;tray.Text="Claude Quota Watch";tray.Visible=true;
  tray.DoubleClick+=(s,e)=>{hidden=false;Pop();};
  var menu=new ContextMenuStrip();
  menu.Items.Add("Hiện bảng",null,(s,e)=>{hidden=false;Pop();});
  menu.Items.Add("Tắt tự khởi động và thoát",null,(s,e)=>{try{File.Delete(startup);Quit();}catch(Exception ex){MessageBox.Show(ex.Message);}});
  menu.Items.Add("Thoát",null,(s,e)=>Quit());tray.ContextMenuStrip=menu;
  FormClosing+=(s,e)=>{if(!closing && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;Dismiss();}};
  timer.Interval=850;timer.Tick+=(s,e)=>Tick();timer.Start();
  var window=Handle;retry=DateTime.Now.AddSeconds(2);Tick();new Thread(Listen){IsBackground=true}.Start();
 }
 void Quit(){stop=closing=true;tray.Dispose();Application.Exit();}
 void Dismiss(){hidden=true;Hide();}
 void Tick(){
  bool any=false,shown=false;
  int session;using(var self=Process.GetCurrentProcess())session=self.SessionId;
  foreach(var p in Process.GetProcessesByName("Claude"))using(p){
   try{if(p.SessionId!=session)continue;
    any=true;var w=p.MainWindowHandle;if(w!=IntPtr.Zero && !IsIconic(w))shown=true;
   }catch{}
  }
  if((any&&!running)||(shown&&!visibleClaude)){hidden=false;Pop();}
  if((!any&&running)||(!shown&&visibleClaude))Hide();
  visibleClaude=shown;running=any;
  if(any&&!connected&&DateTime.Now>retry){
   retry=DateTime.Now.AddSeconds(20);
   try{
    string node=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
    if(File.Exists(Path.Combine(root,@"src\server.mjs"))&&File.Exists(node))
     Process.Start(new ProcessStartInfo(node,@"src\server.mjs"){WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true}).Dispose();
   }catch{}
  }
  Render();
 }
 void Render(){
  head.Text=!connected?"ROUTER   /   Chưa kết nối  ·  8787":active.Count>0?"ROUTER   /   Đang gọi "+active.Count+" tác vụ":"ROUTER   /   Đã kết nối";
  head.ForeColor=connected?Color.Turquoise:Color.Salmon;
  detail.Text=!connected?"Không xác định được nguồn quota":active.Count>0?String.Join("\n",active.Values):DateTime.Now<until?String.Join("\n",recent.Reverse().Take(3)):idle;
 }
 void ApplyEvent(string type,D data){
  if(type=="snapshot"){
   active.Clear();connected=true;
   foreach(D d in (System.Collections.IEnumerable)data["activeRequests"])active[Get(d,"id")]=Source(d)+"   "+Line(d);
  }else if(type=="request_update"||type=="request_finish"){
   D d=(D)data["request"];string id=Get(d,"id"),line=Source(d)+"   "+Line(d);
   bool finished=type=="request_finish";
   if(finished){
    active.Remove(id);if(DateTime.Now>until)recent.Clear();
    recent.Enqueue(DateTime.Now.ToString("HH:mm:ss")+"  "+line);while(recent.Count>5)recent.Dequeue();until=DateTime.Now.AddSeconds(12);
   }else{
    if(Get(d,"activeProviderName")=="" || (active.ContainsKey(id)&&active[id]==line))return;
    active[id]=line;
   }
   if(running||Visible){
    if(hidden&&running){hidden=false;Pop();}
    tray.ShowBalloonTip(3500,"Quota Watch  /  "+Source(d),Line(d),ToolTipIcon.Info);
   }
  }
  Render();
 }
 static HttpWebResponse Open(){
  var req=(HttpWebRequest)WebRequest.Create(url+"/api/events");req.Proxy=null;req.AllowAutoRedirect=false;req.Timeout=2500;req.ReadWriteTimeout=35000;
  return (HttpWebResponse)req.GetResponse();
 }
 void Listen(){
  var js=new JavaScriptSerializer{MaxJsonLength=16000000};
  while(!stop){
   try{
    using(var response=Open())using(var reader=new StreamReader(response.GetResponseStream())){
     string kind="",s;
     while((s=reader.ReadLine())!=null){
      if(s.StartsWith("event: "))kind=s.Substring(7);
      if(s.StartsWith("data: ")&&(kind=="snapshot"||kind=="request_update"||kind=="request_finish")){
       var ev=kind;var obj=js.Deserialize<D>(s.Substring(6));
       Invoke(new Action(()=>ApplyEvent(ev,obj)));
      }
     }
    }
   }catch{}
   connected=false;Thread.Sleep(1800);
  }
 }
 [STAThread] static int Main(string[] args){
  if(args.Length>0&&args[0]=="test"){
   var d=new D{{"activeProviderName","Codex"},{"activeModel","demo"},{"source","mcp-parallel"},{"status","running"}};
   if(!Line(d).Contains("Codex")||Source(d)!="MCP")return 1;
   d["status"]="claude_main";if(Line(d).Contains("Codex"))return 2;
   d["status"]="completed";if(!Line(d).Contains("Đã trả lời"))return 3;
   try{using(var r=Open())using(var reader=new StreamReader(r.GetResponseStream())){
    if(reader.ReadLine()!="event: snapshot")return 4;
    var snap=new JavaScriptSerializer().Deserialize<D>(reader.ReadLine().Substring(6));
    if(!(snap["activeRequests"] is System.Collections.IEnumerable))return 5;
   }}catch{return 6;}return 0;
  }
  bool first;using(var mutex=new Mutex(true,@"Local\ClaudeQuotaWatch_v1",out first)){
   if(!first)return 0;
   Application.EnableVisualStyles();var app=new Watch();Application.Run();GC.KeepAlive(app);
  }return 0;
 }
}

