using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;
using System.Web.Script.Serialization;

// Register a single Windows accelerator only while Claude Desktop is in front.
// UI Automation is queried only on an explicit Ctrl+Enter and at draft delivery.
sealed class Shortcut : NativeWindow, IDisposable {
    const int KeyId = 486;
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder text, int size);
    readonly Timer timer = new Timer { Interval = 100 };
    readonly NotifyIcon tray;
    readonly System.Threading.SynchronizationContext ui = System.Threading.SynchronizationContext.Current;
    bool registered, busy, warned, disposed, postingStatus;
    string phase = "";
    IntPtr pendingTarget;
    bool leftTarget;
    DateTime statusDue;
    readonly HashSet<string> autoSend = new HashSet<string>();
    static readonly Regex Tag = new Regex(@"\[QR:([0-9a-f]{16})\]", RegexOptions.IgnoreCase);
    static readonly Regex MainRole = new Regex("^(main|main landmark|chính|nội dung chính|主要|主內容|主要內容)$", RegexOptions.IgnoreCase);

    public Shortcut(NotifyIcon icon) {
        tray = icon;
        CreateHandle(new CreateParams { Caption = "QuotaWatch shortcut" });
        timer.Tick += (s,e) => Refresh();
        timer.Start();
        Refresh();
    }

    static bool IsClaude(IntPtr h) {
        if (h == IntPtr.Zero) return false;
        int pid;
        GetWindowThreadProcessId(h, out pid);
        try {
            using (var p = Process.GetProcessById(pid)) {
                if (!String.Equals(p.ProcessName, "claude", StringComparison.OrdinalIgnoreCase)) return false;
                var file = p.MainModule.FileName;
                return file.EndsWith(@"\Claude.exe", StringComparison.OrdinalIgnoreCase)
                    && file.IndexOf(@"\claude-code\", StringComparison.OrdinalIgnoreCase) < 0;
            }
        } catch { return false; }
    }

    void Refresh() {
        var foreground = GetForegroundWindow();
        if (pendingTarget != IntPtr.Zero && foreground != pendingTarget) leftTarget = true;
        bool target = IsClaude(foreground);
        if (target && !registered) {
            registered = RegisterHotKey(Handle, KeyId, 0x4002, 0x0D); // MOD_NOREPEAT | MOD_CONTROL
            if (!registered && !warned) Notify("Ctrl+Enter bị ứng dụng khác giữ. Dùng mục Trí nhớ trên popup.", true);
            warned = !registered;
            if (registered) statusDue = DateTime.MinValue;
        } else if (!target && registered) {
            UnregisterHotKey(Handle, KeyId);
            registered = false;
            statusDue = DateTime.MinValue;
        }
        if (!postingStatus && DateTime.UtcNow >= statusDue) {
            statusDue = DateTime.UtcNow.AddSeconds(4);
            ReportStatus(registered);
        }
    }

    void SetPhase(string next) {
        phase = next;
        statusDue = DateTime.MinValue;
        if (!disposed) Refresh();
    }

    async void ReportStatus(bool active) {
        postingStatus = true;
        var body = Json(new { registered = active, phase });
        try { await Task.Run(() => Watch.Request("/api/shortcut/status", body)); }
        catch (WebException) {}
        finally { postingStatus = false; }
    }

    protected override void WndProc(ref Message msg) {
        if (msg.Msg == 0x0312 && msg.WParam.ToInt32() == KeyId) {
            var h = GetForegroundWindow();
            if (registered && IsClaude(h)) {
                // Return from WM_HOTKEY before starting UIA and modal UI.
                ui.Post(_ => {
                    if (!disposed && GetForegroundWindow() == h && IsClaude(h)) Start(h);
                }, null);
            }
            return;
        }
        base.WndProc(ref msg);
    }

    void Notify(string message, bool error = false) {
        if (!disposed) tray.ShowBalloonTip(4500, "Quota Router", message, error ? ToolTipIcon.Warning : ToolTipIcon.Info);
    }

    static string WindowTitle(IntPtr h) {
        var buf = new StringBuilder(512);
        GetWindowText(h, buf, buf.Capacity);
        return buf.ToString();
    }

    static string Json(object value) { return new JavaScriptSerializer().Serialize(value); }
    static string Normalize(string s) { return (s ?? "").Replace("\r", "").Replace("\u200b", "").Trim(); }
    static string ReadText(AutomationElement element) {
        object value;
        if (element.TryGetCurrentPattern(ValuePattern.Pattern, out value))
            return Normalize(((ValuePattern)value).Current.Value);
        if (element.TryGetCurrentPattern(TextPattern.Pattern, out value))
            return Normalize(((TextPattern)value).DocumentRange.GetText(48001));
        return "";
    }

    sealed class Draft {
        public string prompt = "", context = "", title = "", key = "", page = "";
        public AutomationElement editor;
    }

    static bool ChatPage(string url) {
        return Regex.IsMatch(url ?? "", @"^https://claude\.ai/(new|chat/[a-zA-Z0-9-]+)/?([?#].*)?$");
    }

    static string DocumentUrl(AutomationElement document) {
        object value;
        return document.TryGetCurrentPattern(ValuePattern.Pattern, out value)
            ? ((ValuePattern)value).Current.Value : "";
    }

    static Draft ReadDraft(IntPtr h) {
        var draft = new Draft { title = WindowTitle(h) };
        if (GetForegroundWindow() != h || !IsClaude(h)) return draft;
        var root = AutomationElement.FromHandle(h);
        var walker = TreeWalker.RawViewWalker;
        var element = AutomationElement.FocusedElement;
        // Electron can report the document as focused even with a visible caret.
        // Read only the unique Claude composer then, and require manual delivery.
        bool documentFocus = element != null && element.Current.ControlType == ControlType.Document;
        if (documentFocus) {
            if (!ChatPage(DocumentUrl(element))) return draft;
            var boxes = element.FindAll(TreeScope.Descendants, new AndCondition(
                new PropertyCondition(AutomationElement.AutomationIdProperty, "box"),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
                new PropertyCondition(AutomationElement.IsOffscreenProperty, false)));
            if (boxes.Count != 1) return draft;
            element = boxes[0];
        }
        AutomationElement edit = null, main = null, document = null;
        bool found = false;
        for (int n = 0; element != null && n < 45; n++, element = walker.GetParent(element)) {
            if (Automation.Compare(element, root)) { found = true; break; }
            var info = element.Current;
            if (info.IsPassword) return draft;
            string role = info.LocalizedControlType ?? "";
            if (edit == null && (role == "textbox" || info.ControlType == ControlType.Edit)) {
                if (!info.IsEnabled || info.IsOffscreen || info.AutomationId != "box") return draft;
                if (Regex.IsMatch(info.Name ?? "", "search|tìm kiếm|搜尋|password", RegexOptions.IgnoreCase)) return draft;
                edit = element;
            }
            if (main == null && document == null && MainRole.IsMatch(role)) main = element;
            if (info.ControlType == ControlType.Document && document == null) document = element;
        }
        if (!found || edit == null || document == null || main == null || GetForegroundWindow() != h) return draft;
        draft.page = DocumentUrl(document);
        if (!ChatPage(draft.page)) return draft;
        if (!documentFocus && edit.Current.HasKeyboardFocus) draft.editor = edit;
        draft.prompt = ReadText(edit);
        if (!draft.page.StartsWith("https://claude.ai/chat/")) return draft;
        // Never use the entire window (it may include the sidebar and other chat names).
        var bounds = edit.Current.BoundingRectangle;
        if (!bounds.IsEmpty && bounds.Width >= 150) {
            var text = new StringBuilder();
            var nodes = main.FindAll(TreeScope.Descendants,
                new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text),
                                 new PropertyCondition(AutomationElement.IsOffscreenProperty, false)));
            for (int i = Math.Max(0, nodes.Count - 150); i < nodes.Count; i++) {
                // Restrict excerpts to visible text above the composer in its own column.
                var node = nodes[i].Current;
                var rect = node.BoundingRectangle;
                double middle = rect.Left + rect.Width / 2;
                if (rect.IsEmpty || rect.Bottom > bounds.Top || middle < bounds.Left || middle > bounds.Right) continue;
                string part = Normalize(node.Name);
                if (part.Length > 0 && part != draft.prompt) text.AppendLine(part);
            }
            string visible = text.ToString();
            if (draft.prompt.Length > 0) visible = visible.Replace(draft.prompt, "");
            draft.context = visible.Substring(Math.Max(0, visible.Length - 4400)).Trim();
            var tags = Tag.Matches(draft.context);
            if (tags.Count > 0) draft.key = tags[tags.Count - 1].Groups[1].Value.ToLowerInvariant();
        }
        return draft;
    }

    class ThreadInfo {
        public string id { get; set; }
        public string title { get; set; }
        public int count { get; set; }
        public override string ToString() { return id == "" ? title : title + " · " + count + " lượt · " + id.Substring(0, 6); }
    }
    class Options {
        public List<ThreadInfo> threads { get; set; }
        public string[] sources { get; set; }
        public bool locked { get; set; }
        public string model { get; set; }
    }
    class Result {
        public string draft { get; set; }
        public string id { get; set; }
        public string provider { get; set; }
        public string model { get; set; }
    }
    static T Get<T>(string route, string body = null) {
        return new JavaScriptSerializer().Deserialize<T>(Watch.Request(route, body, body == null ? 5000 : 1200000));
    }
    static string Explain(Exception error) {
        var web = error as WebException;
        if (web != null && web.Response != null) {
            try {
                using (var reader = new StreamReader(web.Response.GetResponseStream())) {
                    var data = new JavaScriptSerializer().Deserialize<Dictionary<string,string>>(reader.ReadToEnd());
                    return data["error"];
                }
            } catch {}
        }
        return error.Message;
    }

    static Form Panel(string title, int height) {
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        return new Form {
            Text = title, StartPosition = FormStartPosition.CenterScreen, TopMost = true,
            ClientSize = new Size(490, Math.Min(height, area.Height - 60)),
            Font = new Font("Segoe UI", 10), BackColor = Color.FromArgb(23, 27, 38),
            ForeColor = Color.WhiteSmoke, AutoScroll = true, MaximizeBox = false,
            FormBorderStyle = FormBorderStyle.FixedDialog
        };
    }
    static T Add<T>(Form f, T item, int y, int height, int x = 16, int w = 456) where T : Control {
        item.SetBounds(x, y, w, height);
        item.BackColor = Color.FromArgb(35, 42, 60);
        item.ForeColor = Color.WhiteSmoke;
        if (item is Label || item is CheckBox) item.BackColor = f.BackColor;
        if (item is Button) (item as Button).FlatStyle = FlatStyle.Flat;
        f.Controls.Add(item);
        return item;
    }
    static TextBox Box(Form f, string value, int y, int h) {
        return Add(f, new TextBox { Text = value, Multiline = true, ScrollBars = ScrollBars.Vertical, AcceptsReturn = true }, y, h);
    }

    static bool Review(Draft draft, Options options, ref string key, out bool send) {
        send = false;
        using (var f = Panel("Quota Router  /  Kiểm tra ngữ cảnh", 538)) {
            string route = String.Join(" → ", options.sources);
            Add(f, new Label { Text = (options.locked ? "Đã khóa  ·  " : "Ưu tiên  ·  ") + route,
                AutoEllipsis = true, UseMnemonic = false }, 12, 44);
            Add(f, new Label { Text = "Cuộc chat lưu trên máy" }, 59, 23);
            var threads = Add(f, new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList }, 83, 29);
            options.threads.Insert(0, new ThreadInfo { id = "", title = "Tạo bộ nhớ mới cho cuộc chat này" });
            foreach (var t in options.threads) threads.Items.Add(t);
            string current = key;
            threads.SelectedIndex = Math.Max(0, options.threads.FindIndex(t => t.id == current));
            Add(f, new Label { Text = draft.prompt == "" ? "Không đọc được bản nháp. Dán yêu cầu vào đây" :
                draft.editor == null ? "Kiểm tra yêu cầu · Cần tự sao chép kết quả" : "Yêu cầu" }, 122, 25);
            var ask = Box(f, draft.prompt, 149, 103);
            Add(f, new Label { Text = "Ngữ cảnh gửi kèm tới provider (có thể sửa hoặc xóa)" }, 260, 26);
            var context = Box(f, draft.context, 287, 110);
            var auto = Add(f, new CheckBox { Text = "Tự gửi tóm tắt nếu vẫn đúng ô chat và nội dung", Checked = false,
                Enabled = draft.editor != null && draft.prompt.Length > 0 }, 405, 30);
            Add(f, new Label { Text = "Chỉ gửi nội dung cần thiết. Không gửi mật khẩu hoặc API key." }, 442, 36);
            var cancel = Add(f, new Button { Text = "Hủy", DialogResult = DialogResult.Cancel }, 484, 37, 16, 95);
            var ok = Add(f, new Button { Text = "Gửi qua router", DialogResult = DialogResult.OK }, 484, 37, 276, 196);
            f.CancelButton = cancel;
            ok.Enabled = ask.Text.Trim().Length > 0;
            ask.TextChanged += (s,e) => ok.Enabled = ask.Text.Trim().Length > 0;
            if (f.ShowDialog() != DialogResult.OK) return false;
            draft.prompt = Normalize(ask.Text);
            draft.context = context.Text;
            key = ((ThreadInfo)threads.SelectedItem).id;
            send = auto.Checked;
            return true;
        }
    }

    static void ShowSummary(Result reply) {
        using (var f = Panel("Quota Router  /  Đã nhận kết quả", 375)) {
            Add(f, new Label { Text = "Ô chat đã thay đổi hoặc không thể dán an toàn. Sao chép tóm tắt vào đúng chat Claude. Xem toàn bài ở popup." }, 14, 60);
            Box(f, reply.draft, 78, 223).ReadOnly = true;
            var copy = Add(f, new Button { Text = "Sao chép tóm tắt" }, 315, 38, 259, 213);
            copy.Click += (s,e) => {
                try { Clipboard.SetText(reply.draft); f.Close(); }
                catch { MessageBox.Show(f, "Không ghi được clipboard. Hãy sao chép thủ công."); }
            };
            f.ShowDialog();
        }
    }

    static bool SameDraft(IntPtr h, Draft initial, string expected) {
        if (initial.editor == null || GetForegroundWindow() != h || WindowTitle(h) != initial.title) return false;
        var current = ReadDraft(h);
        return current.editor != null && current.page == initial.page && Automation.Compare(initial.editor, current.editor)
            && current.prompt == Normalize(expected) && current.key == initial.key
            && GetForegroundWindow() == h;
    }

    async Task<bool> Insert(IntPtr h, Draft initial, string original, string summary, bool auto) {
        if (leftTarget || original.Length == 0 || !SameDraft(h, initial, original)) return false;
        object value;
        if (initial.editor.TryGetCurrentPattern(ValuePattern.Pattern, out value) && !((ValuePattern)value).Current.IsReadOnly) {
            try { ((ValuePattern)value).SetValue(summary); }
            catch (InvalidOperationException) {}
            await Task.Delay(180);
        }
        if (SameDraft(h, initial, original)) {
            // Browser contenteditable often does not implement SetValue.
            // Preserve a text clipboard; never replace other clipboard formats.
            var data = Clipboard.GetDataObject();
            if (data != null && data.GetFormats(false).Any(s => s != DataFormats.Text && s != DataFormats.UnicodeText
                    && s != DataFormats.Locale && s != DataFormats.OemText)) return false;
            string old = Clipboard.GetText();
            if (leftTarget || !SameDraft(h, initial, original)) return false;
            Clipboard.SetText(summary);
            try {
                if (GetForegroundWindow() != h) return false;
                SendKeys.SendWait("^a");
                if (!SameDraft(h, initial, original) || Clipboard.GetText() != summary) return false;
                SendKeys.SendWait("^v");
                await Task.Delay(320);
            } finally {
                if (Clipboard.GetText() == summary) {
                    if (old == "") Clipboard.Clear(); else Clipboard.SetText(old);
                }
            }
        }
        if (leftTarget || !SameDraft(h, initial, summary)) return false;
        if (auto) {
            if (GetForegroundWindow() != h || Control.ModifierKeys != Keys.None) return false;
            SendKeys.SendWait("{ENTER}");
        }
        return true;
    }

    async void Start(IntPtr h) {
        if (busy) { Notify("Đang xử lý một lệnh. Không gửi lại."); return; }
        busy = true;
        try {
            SetPhase("reading");
            var original = new Draft { title = WindowTitle(h) };
            try { original = ReadDraft(h); } catch { /* manual entry remains available */ }
            string before = original.prompt;
            var options = await Task.Run(() => Get<Options>("/api/memory"));
            if (options.sources.Length == 0) { Notify("Chưa có nguồn ngoài sẵn sàng. Mở Chi tiết để kiểm tra.", true); return; }
            string key = original.key;
            bool auto = autoSend.Contains(key);
            if (original.editor == null || before == "" || !options.threads.Any(t => t.id == key) || !confirmed.Contains(key)) {
                SetPhase("review");
                if (!Review(original, options, ref key, out auto)) return;
            }
            pendingTarget = h;
            leftTarget = GetForegroundWindow() != h;
            SetPhase("sending");
            var body = Json(new { id = key, prompt = original.prompt, context = original.context });
            Notify("Đang gửi qua " + options.sources[0]);
            var reply = await Task.Run(() => Get<Result>("/api/shortcut", body));
            if (disposed) return;
            confirmed.Add(reply.id);
            if (auto) autoSend.Add(reply.id); else autoSend.Remove(reply.id);
            bool placed = false;
            try { placed = await Insert(h, original, before, reply.draft, auto); }
            catch { /* changed focus, clipboard or editor */ }
            if (!placed) { SetPhase("copy"); ShowSummary(reply); }
            else Notify("✓ " + reply.provider + " · " + reply.model + (auto ? "" : "\nNhấn Enter để lưu tóm tắt vào Claude."));
        } catch (Exception ex) { Notify("Không gửi sang Claude. " + Explain(ex), true); }
        finally { pendingTarget = IntPtr.Zero; busy = false; SetPhase(""); }
    }

    readonly HashSet<string> confirmed = new HashSet<string>();

    public void Dispose() {
        disposed = true;
        timer.Dispose();
        if (registered) UnregisterHotKey(Handle, KeyId);
        DestroyHandle();
    }
}
