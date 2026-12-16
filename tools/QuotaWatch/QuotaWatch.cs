using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// The tray only manages the lifecycle. All controls and live events belong to /?mini=1.
class Watch : ApplicationContext {
    const string Url = "http://127.0.0.1:8787";
    static readonly string Root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
    readonly NotifyIcon tray = new NotifyIcon();
    readonly Shortcut shortcut;
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    readonly int session = Process.GetCurrentProcess().SessionId;
    bool lastClaude, pending, force;
    DateTime retry;
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);

    internal static string Request(string path, string body = null, int timeout = 1500) {
        var req = (HttpWebRequest)WebRequest.Create(Url + path);
        req.Proxy = null;
        req.AllowAutoRedirect = false;
        req.Timeout = req.ReadWriteTimeout = timeout;
        if (path == "/api/shortcut") req.Headers["X-Router-Action"] = "shortcut";
        if (body != null) {
            req.Method = "POST";
            req.ContentType = "application/json";
            using (var writer = new StreamWriter(req.GetRequestStream())) writer.Write(body);
        }
        using (var res = req.GetResponse())
        using (var reader = new StreamReader(res.GetResponseStream())) return reader.ReadToEnd();
    }

    Watch(bool show) {
        tray.Text = "Quota Router";
        tray.Icon = SystemIcons.Information;
        var menu = new ContextMenuStrip();
        menu.Items.Add("Mở popup", null, (s,e) => Open());
        menu.Items.Add("Mở dashboard", null, (s,e) => Process.Start(Url));
        menu.Items.Add("Thoát QuotaWatch", null, (s,e) => ExitThread());
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += (s,e) => Open();
        tray.Visible = true;
        shortcut = new Shortcut(tray);
        timer.Interval = 2200;
        timer.Tick += (s,e) => Check();
        timer.Start();
        if (show) Open(); else Check();
    }

    void Open() {
        force = pending = true;
        Check();
    }

    void Check() {
        bool claude = false;
        foreach (var p in Process.GetProcessesByName("Claude")) using (p) {
            try {
                if (p.SessionId != session) continue;
                var window = p.MainWindowHandle;
                if (window != IntPtr.Zero && !IsIconic(window)) claude = true;
            }
            catch (InvalidOperationException) {}
        }
        if (claude && !lastClaude) pending = true;
        lastClaude = claude;
        if (!pending && !claude) return;
        try {
            string ping = Request("/api/ping");
            if (pending && (force || !ping.Contains("\"autoOpenDashboard\":false")))
                Request("/api/open-dashboard", "{\"force\":true}");
            pending = force = false;
        } catch (WebException) {
            if (DateTime.UtcNow < retry) return;
            retry = DateTime.UtcNow.AddSeconds(20);
            pending = true;
            var start = new ProcessStartInfo("node.exe", @"src\server.mjs") {
                WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true
            };
            try { Process.Start(start).Dispose(); }
            catch (Exception ex) { tray.ShowBalloonTip(3000, "Quota Router", ex.Message, ToolTipIcon.Warning); }
        }
    }

    protected override void ExitThreadCore() {
        shortcut.Dispose();
        timer.Dispose();
        tray.Dispose();
        base.ExitThreadCore();
    }

    [STAThread] static int Main(string[] args) {
        if (!File.Exists(Path.Combine(Root, @"src\server.mjs"))) return 1;
        if (args.Length > 0 && args[0] == "test") return 0;
        bool first;
        using (var mutex = new Mutex(true, @"Local\ClaudeQuotaWatch_v2", out first)) {
            if (!first) {
                try { Request("/api/open-dashboard", "{\"force\":true}"); }
                catch (WebException) { return 2; }
                return 0;
            }
            Application.EnableVisualStyles();
            SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
            Application.Run(new Watch(args.Length > 0 && args[0] == "show"));
        }
        return 0;
    }
}
