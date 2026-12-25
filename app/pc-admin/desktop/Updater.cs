// Standalone, unelevated WPF window. No network, shell commands or renderer IPC.
// The host supplies the approved release only after beforeunload has accepted exit.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Interop;

internal sealed class Updater
{
    [StructLayout(LayoutKind.Sequential)]
    private struct RectPx { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RectPx r);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);

    readonly Window window;
    readonly Process parent;
    readonly IntPtr hwnd;
    readonly string application;
    readonly Version original;
    bool closable, shown;
    readonly string cache = AppDomain.CurrentDomain.BaseDirectory;
    T UI<T>(string name) where T : FrameworkElement { return (T)window.FindName(name); }

    [STAThread]
    static int Main(string[] args)
    {
        try {
            if (args.Length != 2 || !Console.IsInputRedirected || !Console.IsOutputRedirected) return 1;
            using (var owner = Process.GetProcessById(int.Parse(args[0]))) {
                var ui = new Updater(owner, new IntPtr(long.Parse(args[1])));
                return new Application().Run(ui.window);
            }
        } catch { return 1; }
    }

    static Version InstalledVersion(string file)
    {
        var v = FileVersionInfo.GetVersionInfo(file);
        return new Version(v.FileMajorPart, v.FileMinorPart, v.FileBuildPart);
    }

    Updater(Process owner, IntPtr handle)
    {
        parent = owner;
        hwnd = handle;
        int pid;
        if (GetWindowThreadProcessId(hwnd, out pid) == 0 || pid != parent.Id || parent.HasExited)
            throw new InvalidOperationException();
        application = parent.MainModule.FileName;
        if (Path.GetFileName(application) != "医小修工作台.exe") throw new InvalidOperationException();
        original = InstalledVersion(application);
        var assembly = Assembly.GetExecutingAssembly();
        using (var stream = assembly.GetManifestResourceStream("Updater.xaml"))
            window = (Window)XamlReader.Load(stream);
        using (var stream = assembly.GetManifestResourceStream("icon.png")) {
            var logo = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            window.Icon = logo;
            UI<Image>("Logo").Source = logo;
        }
        window.Closing += (s, e) => { e.Cancel = !closable; };
        window.SourceInitialized += (s, e) => {
            RectPx r;
            if (!GetWindowRect(hwnd, out r) || !Position(r.Left, r.Top, r.Right-r.Left, r.Bottom-r.Top))
                throw new InvalidOperationException();
        };
        window.ContentRendered += Ready;
    }

    // The installer only reports phases. The fill positions are visual milestones.
    int SetStage(string label, double fraction, int durationMs)
    {
        UI<TextBlock>("Stage").Text = label;
        var bar = UI<Border>("Bar");
        double start = bar.Width; // Continue from the current frame even if a stage ends early.
        double target = UI<Grid>("Track").ActualWidth * fraction;
        if (!SystemParameters.ClientAreaAnimation) {
            bar.Width = target;
            bar.BeginAnimation(FrameworkElement.WidthProperty, null);
            return 0;
        }
        // Keep the visible width until WPF ticks the new animation clock.
        bar.Width = start;
        var motion = new DoubleAnimation(start, target, TimeSpan.FromMilliseconds(durationMs)) {
            AccelerationRatio = 0.18,
            EasingFunction = fraction < 1
                ? (IEasingFunction)new BackEase { Amplitude = 0.13, EasingMode = EasingMode.EaseOut }
                : new CubicEase { EasingMode = EasingMode.EaseOut }
        };
        bar.BeginAnimation(FrameworkElement.WidthProperty, motion);
        return durationMs;
    }

    bool Position(int x, int y, int w, int h)
    {
        return SetWindowPos(new WindowInteropHelper(window).Handle, IntPtr.Zero, x, y, w, h, 0x0004);
    }

    void Compact()
    {
        // Stop intercepting input outside the card once the workbench goes away.
        RectPx r;
        UI<Grid>("Shade").Background = null;
        if (GetWindowRect(new WindowInteropHelper(window).Handle, out r)) {
            var scale = PresentationSource.FromVisual(window).CompositionTarget.TransformToDevice;
            int w = (int)(480 * scale.M11), h = (int)(260 * scale.M22);
            Position((r.Left+r.Right-w)/2, (r.Top+r.Bottom-h)/2, w, h);
        }
        window.ShowInTaskbar = true;
    }

    void Finish() { closable = true; window.Close(); }

    void Notice(string title, string body, bool reopen)
    {
        UI<TextBlock>("Heading").Text = title;
        UI<TextBlock>("Description").Text = body;
        UI<DockPanel>("Progress").Visibility = Visibility.Collapsed;
        UI<Border>("Bar").BeginAnimation(FrameworkElement.WidthProperty, null);
        UI<StackPanel>("Actions").Visibility = Visibility.Visible;
        var back = UI<Button>("Back");
        var dismiss = UI<Button>("Dismiss");
        if (!reopen) dismiss.Visibility = Visibility.Collapsed;
        dismiss.Click += (s, e) => Finish();
        back.Click += (s, e) => {
            if (reopen) {
                try {
                    if (InstalledVersion(application) < original) throw new InvalidOperationException();
                    Process.Start(new ProcessStartInfo(application) {
                        UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(application)
                    }).Dispose();
                } catch {
                    UI<TextBlock>("Description").Text = "未能重新打开工作台，请联系维护人员检查安装状态。";
                    back.Visibility = Visibility.Collapsed;
                    return;
                }
            }
            Finish();
        };
        closable = true;
        window.Activate();
        back.Focus();
    }

    async void Ready(object sender, EventArgs e)
    {
        if (shown) return;
        shown = true;
        bool committed = false;
        try {
            SetStage("正在准备…", 0.14, 620);
            Console.WriteLine("READY");
            Console.Out.Flush();
            string command = await Task.Run(() => Console.ReadLine());
            if (command == "BLOCKED") {
                Notice("请先核对当前内容", "请先保存输入并核对未确认操作，然后再次点击「重启以更新」。", false);
                return;
            }
            if (command == "FAILED") {
                Notice("更新未通过复核", "未安装更新。请返回工作台，在「更多」中重新检查更新。", false);
                return;
            }
            if (command == null || !command.StartsWith("INSTALL ", StringComparison.Ordinal)) {
                Finish();
                return;
            }
            string[] parts = command.Split(' ');
            if (parts.Length != 4 || !Regex.IsMatch(parts[1], @"^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$")
                || !Regex.IsMatch(parts[3], "^[0-9a-f]{64}$")) throw new InvalidDataException();
            Version version = new Version(parts[1]);
            long size = long.Parse(parts[2]);
            if (version <= original || size <= 0 || size > 256*1024*1024) throw new InvalidDataException();
            committed = true;
            Compact();
            SetStage("正在核对更新…", 0.36, 850);
            if (!await Task.Run(() => parent.WaitForExit(30000))) {
                Notice("未能退出工作台", "请先返回工作台，核对未完成的操作后再试。", false);
                return;
            }
            var setup = Path.Combine(cache, "Yixiaoxiu-Workbench-" + parts[1] + "-x64-Setup.exe");
            int result = await Task.Run(() => Install(setup, size, parts[3]));
            // The outer NSIS process may return a different result than its elevated child.
            // Neither a zero exit nor the presence of a file means the new client started.
            if (!File.Exists(application) || InstalledVersion(application) != version) {
                Notice("更新未完成", result == 1223 ? "已取消 Windows 授权。请返回工作台后重试。" :
                    "未检测到目标版本。请返回工作台确认版本并重新检查更新。", true);
                return;
            }
            SetStage("正在重启…", 0.92, 900);
            if (!await Task.Run(() => WaitForWindow(version))) {
                Notice("请确认更新结果", "新版工作台尚未显示，请重新打开工作台确认版本。", true);
                return;
            }
            await Task.Delay(SetStage("更新完成", 1, 240));
            Finish();
        } catch {
            if (committed) Notice("更新未完成", "请返回工作台确认版本后重试。若无法打开，请联系维护人员。", true);
            else Finish();
        }
    }

    int Install(string setup, long size, string expected)
    {
        if ((File.GetAttributes(setup) & FileAttributes.ReparsePoint) != 0 ||
            (File.GetAttributes(cache) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
        // Keep this exact package read-locked across verification, launch and any UAC handoff.
        using (var file = new FileStream(setup, FileMode.Open, FileAccess.Read, FileShare.Read))
        using (var sha = SHA256.Create()) {
            if (file.Length != size || BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant() != expected)
                throw new InvalidDataException();
            window.Dispatcher.Invoke(() => SetStage("正在安装…", 0.78, 2600));
            using (var task = Process.Start(new ProcessStartInfo(setup, "/S --updated --force-run") {
                UseShellExecute = false, WorkingDirectory = cache
            })) {
                if (!task.WaitForExit(30000)) {
                    window.Dispatcher.Invoke(() => UI<TextBlock>("Description").Text =
                        "仍在等待安装完成，请留意 Windows 是否提示授权。");
                    task.WaitForExit();
                }
                return task.ExitCode;
            }
        }
    }

    bool WaitForWindow(Version target)
    {
        var clock = Stopwatch.StartNew();
        while (clock.Elapsed < TimeSpan.FromSeconds(45)) {
            bool ready = false;
            foreach (var app in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(application))) {
                using (app) {
                    try {
                        if (app.MainWindowHandle != IntPtr.Zero &&
                            string.Equals(app.MainModule.FileName, application, StringComparison.OrdinalIgnoreCase))
                            ready = true;
                    } catch (InvalidOperationException) { }
                      catch (System.ComponentModel.Win32Exception) { }
                }
            }
            if (ready && InstalledVersion(application) == target) return true;
            Thread.Sleep(300);
        }
        return false;
    }
}
