// Native WinForms entry point. No console, no installed Python or administrator rights required.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

[assembly: System.Reflection.AssemblyTitle("PaperLens")]
[assembly: System.Reflection.AssemblyProduct("PaperLens")]
[assembly: System.Reflection.AssemblyDescription("本地双语论文精读工作台")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]

internal static class PaperLens {
    internal static int Port = 8765;
    internal static bool Silent, Lan;
    internal static string Pdf = "", Root = "";
    internal static string Url { get { return "http://127.0.0.1:" + Port; } }
    private static string Instance, ProjectPath, DataPath, DatabasePath, ExchangePath;
    internal static string ExitName { get { return Instance + ".Exit"; } }
    internal static string LanName { get { return Instance + ".Lan"; } }
    internal static string Backend { get { return Path.Combine(Root, "backend"); } }
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    internal static void Error(string message) {
        if (Silent) {
            Debug.WriteLine(message);
            Environment.ExitCode = 1;
        } else {
            MessageBox.Show(message, "PaperLens", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private static string FindRoot() {
        var dir = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
        for (int depth=0; depth<=2; depth++) {
            if (File.Exists(Path.Combine(dir.FullName, "backend", "desktop_server.py"))) return dir.FullName;
            dir = new DirectoryInfo(Path.Combine(dir.FullName, "看论文工具"));
        }
        throw new FileNotFoundException("找不到 PaperLens 的 backend 目录。请完整解压，并把程序和资源目录一起保留。");
    }

    // Match Python's Path.resolve() for Windows directories, including junctions.
    // The data/exchange directories may not have been created at first launch.
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern SafeFileHandle CreateFile(string name, uint access, FileShare share,
        IntPtr security, FileMode mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path,
        uint size, uint flags);

    private static string ResolveFolder(string path) {
        var existing = new DirectoryInfo(Path.GetFullPath(path));
        string tail = "";
        while (!existing.Exists && existing.Parent != null) {
            tail = Path.Combine(existing.Name, tail);
            existing = existing.Parent;
        }
        string resolved = existing.FullName;
        using (var handle = CreateFile(resolved, 0, FileShare.ReadWrite | FileShare.Delete,
                IntPtr.Zero, FileMode.Open, 0x02000000 /* FILE_FLAG_BACKUP_SEMANTICS */, IntPtr.Zero)) {
            if (!handle.IsInvalid) {
                var buffer = new StringBuilder(32768);
                uint length = GetFinalPathNameByHandle(handle, buffer, (uint)buffer.Capacity, 0);
                if (length > 0 && length < buffer.Capacity) {
                    resolved = buffer.ToString();
                    if (resolved.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
                        resolved = @"\\" + resolved.Substring(8);
                    else if (resolved.StartsWith(@"\\?\")) resolved = resolved.Substring(4);
                }
            }
        }
        return Path.Combine(resolved,tail).TrimEnd('\\','/');
    }

    private static string FolderSetting(string name, string fallback) {
        string value = Environment.GetEnvironmentVariable(name);
        // The managed backend resolves relative environment paths from backend/.
        return ResolveFolder(String.IsNullOrEmpty(value)
            ? Path.Combine(Root, fallback) : Path.Combine(Backend, value));
    }

    private static void IdentifyLibrary() {
        Root = FindRoot();
        ProjectPath = ResolveFolder(Root);
        DataPath = FolderSetting("PAPERLENS_DATA_DIR", "data");
        ExchangePath = FolderSetting("PAPERLENS_EXCHANGE_DIR", "workspace_exchange");
        string database = Environment.GetEnvironmentVariable("PAPERLENS_DB_PATH");
        DatabasePath = String.IsNullOrEmpty(database) ? Path.Combine(DataPath,"paper_lens.db")
            : ResolveFolder(Path.Combine(Backend,database));
        string identity = String.Join("\n", ProjectPath, DataPath, DatabasePath, ExchangePath).ToUpperInvariant();
        using (var hash = SHA256.Create()) {
            var bytes = hash.ComputeHash(Encoding.UTF8.GetBytes(identity));
            Instance = "Local\\PaperLens.Reader." + Port + "." + BitConverter.ToString(bytes).Replace("-", "");
        }
    }

    internal static string Python() {
        string runtime = Path.Combine(Root, ".runtime", "python");
        if (Directory.Exists(runtime)) {
            var dirs = Directory.GetDirectories(runtime, "cpython-3.13.*-windows-x86_64-none")
                                .OrderByDescending(x=>x);
            foreach (string d in dirs) {
                string python = Path.Combine(d, "python.exe");
                if (File.Exists(python)) return python;
            }
        }
        string fallback = Path.Combine(Backend, ".venv", "Scripts", "python.exe");
        string cfg = Path.Combine(Backend, ".venv", "pyvenv.cfg");
        if (File.Exists(fallback) && File.Exists(cfg)) {
            foreach (string line in File.ReadAllLines(cfg)) {
                if (line.StartsWith("home = ") && File.Exists(Path.Combine(line.Substring(7), "python.exe")))
                    return fallback;
            }
        }
        throw new FileNotFoundException("未找到完整的 Python 3.13 环境。请运行 desktop\\prepare-runtime.ps1 恢复项目依赖。");
    }

    private static Dictionary<string, object> Request(string path, string payload = null) {
        var request = (HttpWebRequest)WebRequest.Create(Url + path);
        request.Proxy = null;
        request.KeepAlive = false;
        request.Timeout = payload == null ? 1000 : 120000;
        request.ReadWriteTimeout = request.Timeout;
        request.AllowAutoRedirect = false;
        if (payload != null) {
            byte[] bytes = Encoding.UTF8.GetBytes(payload);
            request.Method = "POST";
            request.ContentType = "application/json; charset=utf-8";
            request.ContentLength = bytes.Length;
            using (var stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
        }
        using (var resp = request.GetResponse())
        using (var stream = resp.GetResponseStream())
        using (var reader = new StreamReader(stream, Encoding.UTF8))
            return Json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
    }

    private static InvalidOperationException PortConflict() {
        return new InvalidOperationException("端口 " + Port +
            " 已被另一份 PaperLens 论文库或其他程序使用。请退出原托盘程序，或使用 --port 指定其他端口。");
    }

    private static bool SameFolder(Dictionary<string, object> health, string field, string expected) {
        object value;
        return health.TryGetValue(field, out value) && value is string &&
            String.Equals(((string)value).Replace('/', '\\').TrimEnd('\\'), expected,
                          StringComparison.OrdinalIgnoreCase);
    }

    internal static bool Healthy(out bool lan) {
        lan = false;
        Dictionary<string, object> health;
        try {
            health = Request("/api/health");
        } catch (WebException ex) {
            if (ex.Response != null) ex.Response.Dispose();
            if (ex.Status == WebExceptionStatus.ConnectFailure ||
                    ex.Status == WebExceptionStatus.Timeout) return false;
            throw PortConflict();
        } catch (ArgumentException) { throw PortConflict(); }
        catch (InvalidOperationException) { throw PortConflict(); }
        object status, mode;
        if (health == null || !health.TryGetValue("status", out status) || !Object.Equals(status, "ok")
                || !health.TryGetValue("lan_mode", out mode) || !(mode is bool)
                || !SameFolder(health, "project_root", ProjectPath)
                || !SameFolder(health, "data_dir", DataPath)
                || !SameFolder(health, "db_path", DatabasePath)
                || !SameFolder(health, "exchange_dir", ExchangePath))
            throw PortConflict();
        lan = (bool)mode;
        return true;
    }

    internal static bool WaitReady(Process process) {
        var deadline = Stopwatch.StartNew();
        while (deadline.Elapsed.TotalSeconds < 45) {
            if (process != null && process.HasExited) return false;
            bool lan;
            if (Healthy(out lan)) return true;
            Thread.Sleep(180);
        }
        return false;
    }

    internal static void OpenReader(string pdf = "") {
        bool currentLan;
        if (!Healthy(out currentLan)) throw new Exception("本机阅读服务尚未就绪，请稍后再试。");
        string url = Url + "/";
        if (pdf.Length > 0) {
            if (!File.Exists(pdf) || !String.Equals(Path.GetExtension(pdf), ".pdf", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("请选择已经存在的 PDF 文件。");
            var doc = (Dictionary<string,object>) Request("/api/papers/open-local-path",
                Json.Serialize(new { path=Path.GetFullPath(pdf) }))["paper"];
            url += "?paper=" + Uri.EscapeDataString((string)doc["id"]);
        }
        if (Silent && pdf.Length > 0) return;
        string[] bases = { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) };
        foreach (string rel in new[] { @"Microsoft\Edge\Application\msedge.exe", @"Google\Chrome\Application\chrome.exe" })
            foreach (string folder in bases) {
                string browser = Path.Combine(folder, rel);
                if (File.Exists(browser)) {
                    Process.Start(new ProcessStartInfo(browser, "--app=\"" + url + "\"") { UseShellExecute=true });
                    return;
                }
            }
        Process.Start(new ProcessStartInfo(url) { UseShellExecute=true });
    }

    private static bool Signal(string name) {
        try { using (var handle = EventWaitHandle.OpenExisting(name)) return handle.Set(); }
        catch (WaitHandleCannotBeOpenedException) { return false; }
    }

    [STAThread]
    private static void Main(string[] args) {
        try {
            bool quit = false;
            for (int i = 0; i < args.Length; i++) {
                switch(args[i].ToLowerInvariant()) {
                    case "--quit": quit=true; break;
                    case "--no-browser": Silent=true; break;
                    case "--lan": Lan=true; break;
                    case "--port": Port=Int32.Parse(args[++i]); break;
                    case "--pdf": Pdf=args[++i]; break;
                    default: Pdf=args[i]; break;
                }
            }
            if (Port < 1 || Port > 65535) throw new ArgumentException("端口号不正确。");
            IdentifyLibrary();
            if (quit) {
                if (!Signal(ExitName)) {
                    bool mode;
                    if (Healthy(out mode)) throw new Exception("此服务没有对应的 PaperLens 托盘，请在原启动窗口中停止。");
                }
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool owned;
            using (var mutex = new Mutex(true, Instance, out owned)) {
                bool currentLan;
                if (!owned || Healthy(out currentLan)) {
                    if (!WaitReady(null)) throw new Exception("正在启动的 PaperLens 未响应，请稍后再试。");
                    if (Lan && Healthy(out currentLan) && !currentLan) {
                        if (!Signal(LanName)) throw new Exception("已有本机版服务，需先关闭该服务再开启局域网版。");
                        var wait = Stopwatch.StartNew();
                        while (wait.Elapsed.TotalSeconds < 45 && !(Healthy(out currentLan) && currentLan)) Thread.Sleep(280);
                        if (!currentLan) throw new Exception("切换局域网模式失败，请检查托盘菜单。");
                    }
                    if (!Silent || Pdf.Length > 0) OpenReader(Pdf);
                    return;
                }
                using (var context = new ReaderTray()) Application.Run(context);
                mutex.ReleaseMutex();
            }
        } catch (Exception ex) { Error(ex.GetBaseException().Message); }
    }
}

internal sealed class ReaderTray : ApplicationContext {
    private readonly NotifyIcon tray = new NotifyIcon();
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    private readonly ToolStripMenuItem open = new ToolStripMenuItem("打开阅读器");
    private readonly ToolStripMenuItem lan = new ToolStripMenuItem("允许 iPad 局域网连接");
    private readonly ToolStripMenuItem state = new ToolStripMenuItem("PaperLens · 正在启动");
    private readonly EventWaitHandle quitSignal = new EventWaitHandle(false, EventResetMode.AutoReset, PaperLens.ExitName);
    private readonly EventWaitHandle lanSignal = new EventWaitHandle(false, EventResetMode.AutoReset, PaperLens.LanName);
    private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    private Process server;
    private bool first=true, busy, quitting;
    private string errorLine = "";

    internal ReaderTray() {
        state.Enabled = false;
        open.Font = new Font(open.Font, FontStyle.Bold);
        open.Click += delegate { ShowReader(); };
        lan.Click += delegate {
            if (PaperLens.Lan || MessageBox.Show(
                "启用后，扫描本机二维码的设备可访问论文库与笔记。请仅在可信的私有网络使用。切换会短暂重启阅读服务。",
                "允许局域网访问", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) == DialogResult.OK)
                Restart(!PaperLens.Lan, false);
        };
        menu.Items.Add(state);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(open);
        menu.Items.Add(lan);
        menu.Items.Add("打开工具目录", null, delegate {
            Process.Start(new ProcessStartInfo(PaperLens.Root) { UseShellExecute=true });
        });
        menu.Items.Add("重新启动服务", null, delegate { Restart(PaperLens.Lan, false); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出 PaperLens", null, delegate { Quit(); });
        tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
        tray.Text = "PaperLens · 正在启动";
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { ShowReader(); };
        tray.Visible = true;
        timer.Interval=300;
        timer.Tick += Tick;
        timer.Start();
    }

    private void Tick(object sender, EventArgs e) {
        if (quitSignal.WaitOne(0)) { Quit(); return; }
        if (first) { first=false; Restart(PaperLens.Lan,true); return; }
        if (busy || quitting) return;
        if (lanSignal.WaitOne(0) && !PaperLens.Lan) { Restart(true,false); return; }
        if (server != null && server.HasExited) {
            server.Dispose(); server=null;
            state.Text=tray.Text="PaperLens · 服务已停止";
            tray.ShowBalloonTip(4000, "PaperLens", "服务已停止，可在托盘菜单中重新启动。", ToolTipIcon.Warning);
        }
    }

    private async void ShowReader() {
        if (busy || quitting) return;
        if (server==null || server.HasExited) { Restart(PaperLens.Lan,true); return; }
        try { await Task.Run(() => PaperLens.OpenReader()); }
        catch (Exception ex) { PaperLens.Error(ex.GetBaseException().Message); }
    }

    private async void Restart(bool enableLan, bool launch) {
        if (busy || quitting) return;
        busy = true;
        menu.Enabled=false;
        state.Text=tray.Text="PaperLens · 正在启动";
        try {
            await Task.Run((Action)StopServer);
            if (quitting) return;
            errorLine="";
            string options="-I -X utf8 -u desktop_server.py --managed --port " + PaperLens.Port
                + (enableLan ? " --lan" : "");
            var info=new ProcessStartInfo(PaperLens.Python(),options) {
                WorkingDirectory=PaperLens.Backend, UseShellExecute=false, CreateNoWindow=true,
                WindowStyle=ProcessWindowStyle.Hidden, RedirectStandardInput=true,
                RedirectStandardOutput=true, RedirectStandardError=true, StandardErrorEncoding=Encoding.UTF8
            };
            var child=new Process { StartInfo=info };
            child.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) {
                if (!String.IsNullOrWhiteSpace(e.Data)) errorLine=e.Data;
            };
            child.Start();
            server=child;
            child.BeginErrorReadLine();
            child.BeginOutputReadLine();
            bool ready=await Task.Run(() => PaperLens.WaitReady(child));
            if (quitting) return;
            if (!ready || child.HasExited)
                throw new Exception("阅读服务启动失败，端口可能被占用或运行环境不完整。\n" + errorLine);
            PaperLens.Lan=enableLan;
            lan.Checked=enableLan;
            state.Text=tray.Text=enableLan ? "PaperLens · 局域网已开启" : "PaperLens · 仅本机";
            if (launch && (!PaperLens.Silent || PaperLens.Pdf.Length > 0)) {
                try { await Task.Run(() => PaperLens.OpenReader(PaperLens.Pdf)); }
                catch (Exception ex) { PaperLens.Error("无法打开论文窗口。\n" + ex.GetBaseException().Message); }
            } else if (!PaperLens.Silent)
                tray.ShowBalloonTip(2500,"PaperLens",enableLan ? "已允许局域网连接，请在阅读器里打开 iPad 二维码。" : "本机阅读服务已就绪。",ToolTipIcon.Info);
        } catch (Exception ex) {
            if (!quitting) {
                PaperLens.Error(ex.GetBaseException().Message);
                if (launch || PaperLens.Silent) Quit();
                else { state.Text=tray.Text="PaperLens · 请重启服务"; }
            }
        } finally {
            busy=false;
            if (!quitting) menu.Enabled=true;
        }
    }

    private void StopServer() {
        Process child=Interlocked.Exchange(ref server,null);
        if (child==null) return;
        try {
            if (!child.HasExited) {
                child.StandardInput.Close();
                if (!child.WaitForExit(13000) && !child.HasExited) child.Kill();
            }
        } catch (InvalidOperationException) { }
        finally { child.Dispose(); }
    }

    private void Quit() {
        if (quitting) return;
        quitting=true; timer.Stop(); tray.Visible=false;
        StopServer();
        ExitThread();
    }

    protected override void Dispose(bool disposing) {
        if (disposing) {
            StopServer();
            tray.Visible=false;
            timer.Dispose(); tray.Dispose(); menu.Dispose(); quitSignal.Dispose(); lanSignal.Dispose();
        }
        base.Dispose(disposing);
    }
}
