using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Cutline Setup")]
[assembly: AssemblyDescription("Cutline Video Editor — Автомат суулгагч")]
[assembly: AssemblyProduct("Cutline")]
[assembly: AssemblyVersion("0.2.0.0")]
[assembly: AssemblyFileVersion("0.2.0.0")]

namespace CutlineSetup
{
    static class BuildConfig
    {
        public const string AppName = "Cutline";
        public const string AppVersion = "__APP_VERSION__";
        public const string ElectronVersion = "__ELECTRON_VERSION__";
        public const string ElectronZipUrl = "https://github.com/electron/electron/releases/download/v" + ElectronVersion + "/electron-v" + ElectronVersion + "-win32-x64.zip";
        public static readonly string[] FfmpegZipUrls = new string[]
        {
            "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip",
            "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
            "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
        };
        public const string YtdlpUrl = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
        public const string UvZipUrl = "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip";
        public const string PayloadResourceName = "app-payload.zip";
        public const string LogoResourceName = "logo.png";
    }

    internal sealed class CliOptions
    {
        public string InstallDir;
        public bool AutoStart;
        public bool SkipAi;
        public bool NoLaunch;
        public bool NoShortcut;
    }

    internal sealed class ModernProgressBar : Control
    {
        private double _value;
        public double Value
        {
            get { return _value; }
            set
            {
                double clamped = Math.Max(0.0, Math.Min(100.0, value));
                if (Math.Abs(_value - clamped) > 0.05)
                {
                    _value = clamped;
                    Invalidate();
                }
            }
        }

        public Color TrackColor { get; set; }
        public Color FillStartColor { get; set; }
        public Color FillEndColor { get; set; }

        public ModernProgressBar()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
            TrackColor = Color.FromArgb(36, 38, 48);
            FillStartColor = Color.FromArgb(0, 198, 255);
            FillEndColor = Color.FromArgb(34, 211, 238);
            Height = 14;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            int radius = Height / 2;
            Rectangle rect = new Rectangle(0, 0, Width - 1, Height - 1);

            using (GraphicsPath trackPath = RoundedRect(rect, radius))
            using (SolidBrush trackBrush = new SolidBrush(TrackColor))
            {
                e.Graphics.FillPath(trackBrush, trackPath);
            }

            int fillWidth = (int)Math.Round((Width - 1) * (_value / 100.0));
            if (fillWidth > 2)
            {
                int w = Math.Max(Height, fillWidth);
                if (w > Width - 1) w = Width - 1;
                Rectangle fillRect = new Rectangle(0, 0, w, Height - 1);
                using (GraphicsPath fillPath = RoundedRect(fillRect, radius))
                using (LinearGradientBrush fillBrush = new LinearGradientBrush(fillRect, FillStartColor, FillEndColor, LinearGradientMode.Horizontal))
                {
                    e.Graphics.FillPath(fillBrush, fillPath);
                }
            }
        }

        private static GraphicsPath RoundedRect(Rectangle bounds, int radius)
        {
            GraphicsPath path = new GraphicsPath();
            int d = radius * 2;
            if (d > bounds.Height) d = bounds.Height;
            if (d > bounds.Width) d = bounds.Width;
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    internal sealed class InstallerForm : Form
    {
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private readonly CliOptions _cli;
        private readonly Color _bgDark = Color.FromArgb(17, 17, 22);
        private readonly Color _cardBg = Color.FromArgb(26, 27, 35);
        private readonly Color _borderCol = Color.FromArgb(46, 48, 62);
        private readonly Color _textPrimary = Color.FromArgb(242, 244, 248);
        private readonly Color _textMuted = Color.FromArgb(156, 163, 175);
        private readonly Color _accent = Color.FromArgb(0, 206, 246);
        private readonly Color _successCol = Color.FromArgb(52, 211, 153);
        private readonly Color _errorCol = Color.FromArgb(248, 113, 113);

        private Label _lblSubtitle;
        private TextBox _txtDir;
        private Button _btnBrowse;
        private CheckBox _chkSafeAi;
        private CheckBox _chkShortcut;
        private CheckBox _chkAutoLaunch;
        private Label _lblStatusCore;
        private Label _lblStatusTools;
        private Label _lblStatusAi;
        private Label _lblProgressText;
        private Label _lblPercentText;
        private ModernProgressBar _progressBar;
        private TextBox _txtLog;
        private Button _btnInstall;
        private Button _btnCancel;

        private CancellationTokenSource _cts;
        private bool _isInstalling;
        private bool _installSucceeded;
        private string _logFilePath;

        public int ExitCode { get; private set; }

        public InstallerForm(CliOptions cli)
        {
            _cli = cli;
            ExitCode = 0;
            InitializeUi();
            RefreshExistingStatus();
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                int dark = 1;
                DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
            }
            catch { }
        }

        private void InitializeUi()
        {
            Text = BuildConfig.AppName + " — Автомат суулгагч";
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(580, 536);
            AutoScaleMode = AutoScaleMode.Font;
            BackColor = _bgDark;
            ForeColor = _textPrimary;
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch { }

            // Header panel
            Panel header = new Panel();
            header.Bounds = new Rectangle(0, 0, 580, 86);
            header.BackColor = Color.FromArgb(21, 22, 29);
            Controls.Add(header);

            PictureBox picLogo = new PictureBox();
            picLogo.Bounds = new Rectangle(24, 18, 50, 50);
            picLogo.SizeMode = PictureBoxSizeMode.Zoom;
            picLogo.BackColor = Color.Transparent;
            Image logoImg = LoadEmbeddedLogo();
            if (logoImg != null) picLogo.Image = logoImg;
            header.Controls.Add(picLogo);

            Label lblTitle = new Label();
            lblTitle.Text = "Cutline Video Editor";
            lblTitle.Font = new Font("Segoe UI Semibold", 15f, FontStyle.Bold);
            lblTitle.ForeColor = _textPrimary;
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(86, 17);
            header.Controls.Add(lblTitle);

            Label lblVer = new Label();
            lblVer.Text = "v" + BuildConfig.AppVersion;
            lblVer.Font = new Font("Segoe UI Semibold", 8.5f, FontStyle.Bold);
            lblVer.ForeColor = Color.FromArgb(14, 24, 34);
            lblVer.BackColor = _accent;
            lblVer.AutoSize = true;
            lblVer.Padding = new Padding(6, 2, 6, 2);
            lblVer.Location = new Point(lblTitle.Left + lblTitle.PreferredWidth + 10, 22);
            header.Controls.Add(lblVer);

            _lblSubtitle = new Label();
            _lblSubtitle.Text = "Бүх шаардлагатай хэрэгслийг ноут дээр автоматаар татаж суулгана.";
            _lblSubtitle.Font = new Font("Segoe UI", 9f);
            _lblSubtitle.ForeColor = _textMuted;
            _lblSubtitle.AutoSize = true;
            _lblSubtitle.Location = new Point(87, 48);
            header.Controls.Add(_lblSubtitle);

            Panel divider = new Panel();
            divider.Bounds = new Rectangle(0, 85, 580, 1);
            divider.BackColor = _borderCol;
            header.Controls.Add(divider);

            // Install directory row
            Label lblDirTitle = new Label();
            lblDirTitle.Text = "Суулгах хавтас";
            lblDirTitle.Font = new Font("Segoe UI Semibold", 9f);
            lblDirTitle.ForeColor = _textMuted;
            lblDirTitle.AutoSize = true;
            lblDirTitle.Location = new Point(24, 100);
            Controls.Add(lblDirTitle);

            _txtDir = new TextBox();
            _txtDir.Bounds = new Rectangle(24, 121, 434, 26);
            _txtDir.BackColor = _cardBg;
            _txtDir.ForeColor = _textPrimary;
            _txtDir.BorderStyle = BorderStyle.FixedSingle;
            _txtDir.Font = new Font("Segoe UI", 9.5f);
            _txtDir.Text = !string.IsNullOrEmpty(_cli.InstallDir)
                ? _cli.InstallDir
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Cutline");
            _txtDir.TextChanged += delegate { RefreshExistingStatus(); };
            Controls.Add(_txtDir);

            _btnBrowse = new Button();
            _btnBrowse.Text = "Өөрчлөх...";
            _btnBrowse.Bounds = new Rectangle(466, 120, 90, 27);
            _btnBrowse.FlatStyle = FlatStyle.Flat;
            _btnBrowse.FlatAppearance.BorderColor = _borderCol;
            _btnBrowse.BackColor = _cardBg;
            _btnBrowse.ForeColor = _textPrimary;
            _btnBrowse.Cursor = Cursors.Hand;
            _btnBrowse.Click += delegate
            {
                using (FolderBrowserDialog fbd = new FolderBrowserDialog())
                {
                    fbd.Description = "Cutline суулгах хавтас сонгоно уу";
                    fbd.SelectedPath = _txtDir.Text;
                    if (fbd.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(fbd.SelectedPath))
                    {
                        string chosen = fbd.SelectedPath;
                        if (!chosen.EndsWith("Cutline", StringComparison.OrdinalIgnoreCase))
                            chosen = Path.Combine(chosen, "Cutline");
                        _txtDir.Text = chosen;
                    }
                }
            };
            Controls.Add(_btnBrowse);

            // Components card
            Panel card = new Panel();
            card.Bounds = new Rectangle(24, 158, 532, 160);
            card.BackColor = _cardBg;
            card.Paint += delegate(object s, PaintEventArgs pe)
            {
                using (Pen p = new Pen(_borderCol))
                    pe.Graphics.DrawRectangle(p, 0, 0, card.Width - 1, card.Height - 1);
            };
            Controls.Add(card);

            Label lblCompHeader = new Label();
            lblCompHeader.Text = "СУУХ БҮРЭЛДЭХҮҮНҮҮД";
            lblCompHeader.Font = new Font("Segoe UI Semibold", 8f, FontStyle.Bold);
            lblCompHeader.ForeColor = _textMuted;
            lblCompHeader.AutoSize = true;
            lblCompHeader.Location = new Point(14, 11);
            card.Controls.Add(lblCompHeader);

            _lblStatusCore = new Label();
            _lblStatusCore.AutoSize = true;
            _lblStatusCore.Location = new Point(14, 34);
            _lblStatusCore.ForeColor = _textPrimary;
            card.Controls.Add(_lblStatusCore);

            _lblStatusTools = new Label();
            _lblStatusTools.AutoSize = true;
            _lblStatusTools.Location = new Point(14, 58);
            _lblStatusTools.ForeColor = _textPrimary;
            card.Controls.Add(_lblStatusTools);

            _chkSafeAi = new CheckBox();
            _chkSafeAi.Text = "Safe +18 Webtoon AI шүүгч суулгах (Python + 7 AI модел, ~650 MB)";
            _chkSafeAi.AutoSize = true;
            _chkSafeAi.Location = new Point(14, 85);
            _chkSafeAi.ForeColor = _textPrimary;
            _chkSafeAi.Checked = !_cli.SkipAi;
            card.Controls.Add(_chkSafeAi);

            _lblStatusAi = new Label();
            _lblStatusAi.AutoSize = true;
            _lblStatusAi.Location = new Point(32, 108);
            _lblStatusAi.Font = new Font("Segoe UI", 8.2f);
            _lblStatusAi.ForeColor = _textMuted;
            _lblStatusAi.Text = "Энийг чагтлахгүй бол хурдан сууна; дараа нь програм дотроосоо 1 дарж суулгаж болно.";
            card.Controls.Add(_lblStatusAi);

            _chkShortcut = new CheckBox();
            _chkShortcut.Text = "Desktop болон Start цэсэнд Cutline товчлол үүсгэх";
            _chkShortcut.AutoSize = true;
            _chkShortcut.Location = new Point(14, 130);
            _chkShortcut.Font = new Font("Segoe UI", 8.5f);
            _chkShortcut.ForeColor = _textMuted;
            _chkShortcut.Checked = !_cli.NoShortcut;
            card.Controls.Add(_chkShortcut);

            // Progress area
            _lblProgressText = new Label();
            _lblProgressText.Text = "Бэлэн байна. \"Суулгах\" товч дарж эхлүүлнэ үү.";
            _lblProgressText.Font = new Font("Segoe UI Semibold", 9f);
            _lblProgressText.ForeColor = _textPrimary;
            _lblProgressText.AutoEllipsis = true;
            _lblProgressText.Bounds = new Rectangle(24, 330, 465, 20);
            Controls.Add(_lblProgressText);

            _lblPercentText = new Label();
            _lblPercentText.Text = "0%";
            _lblPercentText.Font = new Font("Segoe UI Semibold", 9f);
            _lblPercentText.ForeColor = _accent;
            _lblPercentText.TextAlign = ContentAlignment.MiddleRight;
            _lblPercentText.Bounds = new Rectangle(492, 330, 64, 20);
            Controls.Add(_lblPercentText);

            _progressBar = new ModernProgressBar();
            _progressBar.Bounds = new Rectangle(24, 354, 532, 14);
            _progressBar.Value = 0;
            Controls.Add(_progressBar);

            // Log output box
            _txtLog = new TextBox();
            _txtLog.Bounds = new Rectangle(24, 378, 532, 94);
            _txtLog.Multiline = true;
            _txtLog.ReadOnly = true;
            _txtLog.ScrollBars = ScrollBars.Vertical;
            _txtLog.BackColor = Color.FromArgb(14, 15, 20);
            _txtLog.ForeColor = Color.FromArgb(170, 180, 195);
            _txtLog.BorderStyle = BorderStyle.FixedSingle;
            _txtLog.Font = new Font("Consolas", 8.2f);
            Controls.Add(_txtLog);

            // Bottom bar
            _chkAutoLaunch = new CheckBox();
            _chkAutoLaunch.Text = "Дууссаны дараа Cutline нээх";
            _chkAutoLaunch.AutoSize = true;
            _chkAutoLaunch.Location = new Point(24, 492);
            _chkAutoLaunch.ForeColor = _textMuted;
            _chkAutoLaunch.Checked = !_cli.NoLaunch;
            Controls.Add(_chkAutoLaunch);

            _btnCancel = new Button();
            _btnCancel.Text = "Хаах";
            _btnCancel.Bounds = new Rectangle(354, 484, 94, 34);
            _btnCancel.FlatStyle = FlatStyle.Flat;
            _btnCancel.FlatAppearance.BorderColor = _borderCol;
            _btnCancel.BackColor = _cardBg;
            _btnCancel.ForeColor = _textPrimary;
            _btnCancel.Cursor = Cursors.Hand;
            _btnCancel.Click += OnCancelClick;
            Controls.Add(_btnCancel);

            _btnInstall = new Button();
            _btnInstall.Text = "Суулгах";
            _btnInstall.Bounds = new Rectangle(456, 484, 100, 34);
            _btnInstall.FlatStyle = FlatStyle.Flat;
            _btnInstall.FlatAppearance.BorderSize = 0;
            _btnInstall.BackColor = _accent;
            _btnInstall.ForeColor = Color.FromArgb(12, 18, 24);
            _btnInstall.Font = new Font("Segoe UI Semibold", 9.5f, FontStyle.Bold);
            _btnInstall.Cursor = Cursors.Hand;
            _btnInstall.Click += OnInstallClick;
            Controls.Add(_btnInstall);

            Shown += delegate
            {
                if (_cli.AutoStart)
                {
                    StartInstallAsync();
                }
            };

            FormClosing += delegate(object sender, FormClosingEventArgs e)
            {
                if (_isInstalling)
                {
                    if (_cts != null) _cts.Cancel();
                }
            };
        }

        private Image LoadEmbeddedLogo()
        {
            try
            {
                Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(BuildConfig.LogoResourceName);
                if (s != null)
                {
                    using (s)
                    {
                        return Image.FromStream(s);
                    }
                }
            }
            catch { }
            try
            {
                Stream zipStream = Assembly.GetExecutingAssembly().GetManifestResourceStream(BuildConfig.PayloadResourceName);
                if (zipStream != null)
                {
                    using (zipStream)
                    using (ZipArchive archive = new ZipArchive(zipStream, ZipArchiveMode.Read))
                    {
                        foreach (ZipArchiveEntry entry in archive.Entries)
                        {
                            if (entry.Name.Equals("logo.png", StringComparison.OrdinalIgnoreCase))
                            {
                                using (Stream es = entry.Open())
                                using (MemoryStream ms = new MemoryStream())
                                {
                                    es.CopyTo(ms);
                                    ms.Position = 0;
                                    return Image.FromStream(ms);
                                }
                            }
                        }
                    }
                }
            }
            catch { }
            return null;
        }

        private void RefreshExistingStatus()
        {
            if (_isInstalling) return;
            string dir = (_txtDir.Text ?? "").Trim();
            bool hasElectron = IsElectronReady(dir);
            bool hasFfmpeg = IsFfmpegReady(dir);
            bool hasYtdlp = IsYtdlpReady(dir);
            bool hasAi = IsSafeAiReady(dir);

            _lblStatusCore.Text = hasElectron
                ? "• Cutline програм + Electron v" + BuildConfig.ElectronVersion + " — Бэлэн ✓ (зөвхөн програм шинэчилнэ)"
                : "• Cutline програм + Electron v" + BuildConfig.ElectronVersion + " (~111 MB татна)";

            if (hasFfmpeg && hasYtdlp)
                _lblStatusTools.Text = "• FFmpeg + FFprobe + yt-dlp — Бэлэн ✓ (дахиж татахгүй)";
            else if (hasFfmpeg)
                _lblStatusTools.Text = "• FFmpeg бэлэн ✓, yt-dlp (~22 MB татна)";
            else
                _lblStatusTools.Text = "• FFmpeg + FFprobe + yt-dlp (~136 MB татна)";

            if (hasAi)
            {
                _lblStatusAi.Text = "Safe +18 AI орчин болон 7 модел бэлэн байна ✓ (дахиж татахгүй).";
                _lblStatusAi.ForeColor = _successCol;
            }
            else
            {
                _lblStatusAi.Text = "Энийг чагтлахгүй бол хурдан сууна; дараа нь програм дотроосоо 1 дарж суулгаж болно.";
                _lblStatusAi.ForeColor = _textMuted;
            }

            if (hasElectron)
                _btnInstall.Text = "Шинэчлэх";
            else
                _btnInstall.Text = "Суулгах";
        }

        private static string StateFile(string dir, string name)
        {
            return Path.Combine(dir, "resources", ".installer-state", name);
        }

        private static bool IsElectronReady(string dir)
        {
            if (string.IsNullOrEmpty(dir)) return false;
            string exe = Path.Combine(dir, "Cutline.exe");
            string verFile = StateFile(dir, "electron.ver");
            if (!File.Exists(exe) || !File.Exists(verFile)) return false;
            try
            {
                return File.ReadAllText(verFile, Encoding.UTF8).Trim() == BuildConfig.ElectronVersion;
            }
            catch { return false; }
        }

        private static bool IsFfmpegReady(string dir)
        {
            if (string.IsNullOrEmpty(dir)) return false;
            return File.Exists(Path.Combine(dir, "resources", "recap-tools", "ffmpeg.exe"))
                && File.Exists(Path.Combine(dir, "resources", "recap-tools", "ffprobe.exe"));
        }

        private static bool IsYtdlpReady(string dir)
        {
            if (string.IsNullOrEmpty(dir)) return false;
            return File.Exists(Path.Combine(dir, "resources", "recap-tools", "yt-dlp.exe"));
        }

        private static bool IsSafeVenvReady(string dir)
        {
            if (string.IsNullOrEmpty(dir)) return false;
            return File.Exists(Path.Combine(dir, "resources", "safe-recap", "venv", "Scripts", "python.exe"))
                && File.Exists(StateFile(dir, "safe-venv.ready"));
        }

        private static bool IsSafeModelsReady(string dir)
        {
            if (string.IsNullOrEmpty(dir)) return false;
            string hfDir = Path.Combine(dir, "resources", "hf");
            return File.Exists(Path.Combine(hfDir, ".warmup-complete"))
                || (Directory.Exists(Path.Combine(hfDir, "models--deepghs--wd14_tagger_with_embeddings"))
                    && Directory.Exists(Path.Combine(hfDir, "models--deepghs--anime_censor_detection")));
        }

        private static bool IsSafeAiReady(string dir)
        {
            return IsSafeVenvReady(dir) && IsSafeModelsReady(dir);
        }

        private void AppendLog(string message)
        {
            string line = "[" + DateTime.Now.ToString("HH:mm:ss") + "] " + message;
            if (!string.IsNullOrEmpty(_logFilePath))
            {
                try { File.AppendAllText(_logFilePath, line + Environment.NewLine, Encoding.UTF8); } catch { }
            }
            AppendLogUi(line);
        }

        private void AppendLogUi(string line)
        {
            if (IsDisposed) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action<string>(AppendLogUi), line); } catch { }
                return;
            }
            _txtLog.AppendText(line + Environment.NewLine);
        }

        private void SetProgress(double percent, string text)
        {
            if (IsDisposed) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action<double, string>(SetProgress), percent, text); } catch { }
                return;
            }
            double clamped = Math.Max(0.0, Math.Min(100.0, percent));
            _progressBar.Value = clamped;
            _lblPercentText.Text = ((int)Math.Round(clamped)) + "%";
            if (!string.IsNullOrEmpty(text))
            {
                _lblProgressText.Text = text;
            }
        }

        private void OnCancelClick(object sender, EventArgs e)
        {
            if (_isInstalling)
            {
                if (_cts != null)
                {
                    _btnCancel.Enabled = false;
                    AppendLog("Цуцалж байна...");
                    _cts.Cancel();
                }
            }
            else
            {
                Close();
            }
        }

        private void OnInstallClick(object sender, EventArgs e)
        {
            if (_installSucceeded)
            {
                LaunchInstalledApp(_txtDir.Text.Trim());
                Close();
                return;
            }
            StartInstallAsync();
        }

        private async void StartInstallAsync()
        {
            if (_isInstalling) return;
            string installDir = (_txtDir.Text ?? "").Trim();
            if (string.IsNullOrEmpty(installDir))
            {
                MessageBox.Show(this, "Суулгах хавтасны зам хоосон байна.", "Алдаа", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            bool installAi = _chkSafeAi.Checked;
            bool createShortcuts = _chkShortcut.Checked;
            bool autoLaunch = _chkAutoLaunch.Checked;

            _isInstalling = true;
            _installSucceeded = false;
            _cts = new CancellationTokenSource();

            _txtDir.Enabled = false;
            _btnBrowse.Enabled = false;
            _chkSafeAi.Enabled = false;
            _chkShortcut.Enabled = false;
            _btnInstall.Enabled = false;
            _btnCancel.Text = "Болих";
            _lblProgressText.ForeColor = _textPrimary;
            _txtLog.Clear();

            try
            {
                Directory.CreateDirectory(installDir);
                _logFilePath = Path.Combine(installDir, "install.log");
                try { File.WriteAllText(_logFilePath, "=== Cutline Setup v" + BuildConfig.AppVersion + " ===" + Environment.NewLine, Encoding.UTF8); } catch { }

                await Task.Run(delegate
                {
                    RunInstallPipeline(installDir, installAi, createShortcuts, _cts.Token);
                }, _cts.Token);

                _installSucceeded = true;
                ExitCode = 0;
                SetProgress(100, "Cutline амжилттай суулаа!");
                _lblProgressText.ForeColor = _successCol;
                AppendLog("Бүх алхам амжилттай дууслаа.");

                _btnInstall.Text = "Cutline нээх";
                _btnInstall.Enabled = true;
                _btnCancel.Text = "Хаах";
                _btnCancel.Enabled = true;

                if (autoLaunch)
                {
                    AppendLog("Cutline нээж байна...");
                    LaunchInstalledApp(installDir);
                }

                if (_cli.AutoStart)
                {
                    Close();
                }
            }
            catch (OperationCanceledException)
            {
                ExitCode = 2;
                SetProgress(0, "Суулгалт цуцлагдлаа.");
                _lblProgressText.ForeColor = _textMuted;
                AppendLog("Хэрэглэгч суулгалтыг цуцаллаа.");
                RestoreIdleUi();
                if (_cli.AutoStart) Close();
            }
            catch (Exception ex)
            {
                ExitCode = 1;
                SetProgress(_progressBar.Value, "Алдаа гарлаа: " + ex.Message);
                _lblProgressText.ForeColor = _errorCol;
                AppendLog("АЛДАА: " + ex.ToString());
                RestoreIdleUi();
                if (!_cli.AutoStart)
                {
                    MessageBox.Show(
                        this,
                        "Суулгах явцад алдаа гарлаа:\r\n\r\n" + ex.Message + "\r\n\r\nИнтернэт холболтоо шалгаад дахин \"Суулгах\" дарна уу (татсан файлууд хадгалагдана).",
                        "Cutline Суулгагч",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                else
                {
                    Close();
                }
            }
            finally
            {
                _isInstalling = false;
                if (_cts != null)
                {
                    _cts.Dispose();
                    _cts = null;
                }
            }
        }

        private void RestoreIdleUi()
        {
            _txtDir.Enabled = true;
            _btnBrowse.Enabled = true;
            _chkSafeAi.Enabled = true;
            _chkShortcut.Enabled = true;
            _btnInstall.Enabled = true;
            _btnCancel.Text = "Хаах";
            _btnCancel.Enabled = true;
            RefreshExistingStatus();
        }

        private void RunInstallPipeline(string installDir, bool installAi, bool createShortcuts, CancellationToken token)
        {
            string resourcesDir = Path.Combine(installDir, "resources");
            string stateDir = Path.Combine(resourcesDir, ".installer-state");
            string toolsDir = Path.Combine(resourcesDir, "recap-tools");
            string tempDir = Path.Combine(Path.GetTempPath(), "cutline-setup-cache");

            Directory.CreateDirectory(installDir);
            Directory.CreateDirectory(resourcesDir);
            Directory.CreateDirectory(stateDir);
            Directory.CreateDirectory(toolsDir);
            Directory.CreateDirectory(tempDir);

            // Close any running Cutline from the same install folder before touching files
            StopRunningCutline(installDir);
            token.ThrowIfCancellationRequested();

            // Progress weight ranges depending on whether Safe AI is selected
            double pElectronStart = 2, pElectronEnd = installAi ? 25 : 42;
            double pAppStart = pElectronEnd, pAppEnd = pElectronEnd + 5;
            double pFfmpegStart = pAppEnd, pFfmpegEnd = installAi ? 48 : 82;
            double pYtdlpStart = pFfmpegEnd, pYtdlpEnd = installAi ? 54 : 95;
            double pAiStart = pYtdlpEnd, pAiEnd = 96;

            // STEP 1: Electron Runtime
            if (!IsElectronReady(installDir))
            {
                AppendLog("1/5 · Electron v" + BuildConfig.ElectronVersion + " татаж байна...");
                string elZip = Path.Combine(tempDir, "electron-v" + BuildConfig.ElectronVersion + "-win32-x64.zip");
                DownloadWithRetry(
                    new string[] { BuildConfig.ElectronZipUrl },
                    elZip,
                    "Electron v" + BuildConfig.ElectronVersion + " татаж байна",
                    pElectronStart,
                    pElectronStart + (pElectronEnd - pElectronStart) * 0.80,
                    20 * 1024 * 1024,
                    token
                );

                SetProgress(pElectronStart + (pElectronEnd - pElectronStart) * 0.85, "Electron задалж байна...");
                AppendLog("Electron задалж байна...");
                ExtractElectronZip(elZip, installDir, token);
                try { File.Delete(elZip); } catch { }
                File.WriteAllText(StateFile(installDir, "electron.ver"), BuildConfig.ElectronVersion, Encoding.UTF8);
                AppendLog("Electron v" + BuildConfig.ElectronVersion + " суулаа.");
            }
            else
            {
                AppendLog("1/5 · Electron v" + BuildConfig.ElectronVersion + " аль хэдийн бэлэн байна — алгаслаа.");
            }
            SetProgress(pElectronEnd, "Cutline програмын файлууд суулгаж байна...");
            token.ThrowIfCancellationRequested();

            // STEP 2: Extract Embedded Cutline App Payload (~1.2 MB)
            AppendLog("2/5 · Cutline програмын код болон тохиргоог суулгаж байна...");
            ExtractEmbeddedAppPayload(installDir, token);
            AppendLog("Cutline v" + BuildConfig.AppVersion + " файлууд бэлэн боллоо.");
            SetProgress(pAppEnd, "FFmpeg шалгаж байна...");
            token.ThrowIfCancellationRequested();

            // STEP 3: FFmpeg + FFprobe
            if (!IsFfmpegReady(installDir))
            {
                AppendLog("3/5 · FFmpeg + FFprobe татаж байна...");
                string ffZip = Path.Combine(tempDir, "ffmpeg-essentials.zip");
                DownloadWithRetry(
                    BuildConfig.FfmpegZipUrls,
                    ffZip,
                    "FFmpeg + FFprobe татаж байна",
                    pFfmpegStart,
                    pFfmpegStart + (pFfmpegEnd - pFfmpegStart) * 0.82,
                    20 * 1024 * 1024,
                    token
                );

                SetProgress(pFfmpegStart + (pFfmpegEnd - pFfmpegStart) * 0.88, "FFmpeg + FFprobe задалж байна...");
                AppendLog("FFmpeg + FFprobe задалж байна...");
                ExtractFfmpegBinaries(ffZip, toolsDir, token);
                try { File.Delete(ffZip); } catch { }
                File.WriteAllText(StateFile(installDir, "ffmpeg.ready"), DateTime.UtcNow.ToString("o"), Encoding.UTF8);
                AppendLog("FFmpeg + FFprobe суулаа.");
            }
            else
            {
                AppendLog("3/5 · FFmpeg + FFprobe аль хэдийн бэлэн байна — алгаслаа.");
            }
            SetProgress(pFfmpegEnd, "yt-dlp шалгаж байна...");
            token.ThrowIfCancellationRequested();

            // STEP 4: yt-dlp
            if (!IsYtdlpReady(installDir))
            {
                AppendLog("4/5 · yt-dlp татаж байна...");
                string ytdlpDest = Path.Combine(toolsDir, "yt-dlp.exe");
                DownloadWithRetry(
                    new string[] { BuildConfig.YtdlpUrl },
                    ytdlpDest,
                    "yt-dlp татаж байна",
                    pYtdlpStart,
                    pYtdlpEnd,
                    5 * 1024 * 1024,
                    token
                );
                File.WriteAllText(StateFile(installDir, "ytdlp.ready"), DateTime.UtcNow.ToString("o"), Encoding.UTF8);
                AppendLog("yt-dlp суулаа.");
            }
            else
            {
                AppendLog("4/5 · yt-dlp аль хэдийн бэлэн байна — алгаслаа.");
            }
            SetProgress(pYtdlpEnd, installAi ? "Safe +18 AI орчин бэлдэж байна..." : "Товчлол үүсгэж байна...");
            token.ThrowIfCancellationRequested();

            // STEP 5: Optional Safe +18 AI Filter (uv + Python 3.12 + ONNX + 7 HuggingFace models)
            if (installAi)
            {
                InstallSafeRecapAi(installDir, toolsDir, tempDir, pAiStart, pAiEnd, token);
            }
            else
            {
                AppendLog("5/5 · Safe +18 AI шүүгчийг алгаслаа (дараа нь програм дотроосоо суулгаж болно).");
            }

            // STEP 6: Shortcuts + Uninstall Helper
            SetProgress(97, "Товчлол болон бүртгэл үүсгэж байна...");
            WriteUninstallerHelper(installDir);
            if (createShortcuts)
            {
                CreateShortcuts(installDir);
                RegisterPerUserUninstall(installDir);
                AppendLog("Desktop болон Start цэсний товчлол үүслээ.");
            }
        }

        private void StopRunningCutline(string installDir)
        {
            try
            {
                string targetExe = Path.GetFullPath(Path.Combine(installDir, "Cutline.exe"));
                Process[] procs = Process.GetProcessesByName("Cutline");
                foreach (Process p in procs)
                {
                    try
                    {
                        string path = p.MainModule != null ? Path.GetFullPath(p.MainModule.FileName) : "";
                        if (string.Equals(path, targetExe, StringComparison.OrdinalIgnoreCase))
                        {
                            AppendLog("Ажиллаж байгаа Cutline-ийг түр хааж байна...");
                            p.CloseMainWindow();
                            if (!p.WaitForExit(3000))
                            {
                                p.Kill();
                                p.WaitForExit(3000);
                            }
                        }
                    }
                    catch { }
                    finally { p.Dispose(); }
                }
            }
            catch { }
        }

        private void DownloadWithRetry(string[] urls, string destPath, string label, double pStart, double pEnd, long minBytes, CancellationToken token)
        {
            Exception lastErr = null;
            for (int uIdx = 0; uIdx < urls.Length; uIdx++)
            {
                string url = urls[uIdx];
                for (int attempt = 1; attempt <= 3; attempt++)
                {
                    token.ThrowIfCancellationRequested();
                    string partPath = destPath + ".part";
                    try
                    {
                        if (attempt > 1)
                        {
                            AppendLog(string.Format("Дахин оролдож байна ({0}/3)...", attempt));
                            Thread.Sleep(1500 * attempt);
                        }

                        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                        req.UserAgent = "Cutline-Setup/" + BuildConfig.AppVersion;
                        req.AllowAutoRedirect = true;
                        req.Timeout = 30000;
                        req.ReadWriteTimeout = 30000;

                        using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                        using (Stream netStream = resp.GetResponseStream())
                        using (FileStream fs = new FileStream(partPath, FileMode.Create, FileAccess.Write, FileShare.None, 65536))
                        {
                            long totalBytes = resp.ContentLength;
                            byte[] buffer = new byte[65536];
                            long downloaded = 0;
                            Stopwatch sw = Stopwatch.StartNew();
                            long lastUiMs = 0;

                            int read;
                            while ((read = netStream.Read(buffer, 0, buffer.Length)) > 0)
                            {
                                token.ThrowIfCancellationRequested();
                                fs.Write(buffer, 0, read);
                                downloaded += read;

                                long nowMs = sw.ElapsedMilliseconds;
                                if (nowMs - lastUiMs >= 140)
                                {
                                    lastUiMs = nowMs;
                                    double mbDone = downloaded / (1024.0 * 1024.0);
                                    double speed = nowMs > 250 ? mbDone / (nowMs / 1000.0) : 0;
                                    if (totalBytes > 0)
                                    {
                                        double frac = (double)downloaded / totalBytes;
                                        double mbTotal = totalBytes / (1024.0 * 1024.0);
                                        double curP = pStart + (pEnd - pStart) * Math.Min(1.0, frac);
                                        SetProgress(curP, string.Format("{0}... {1:F1} / {2:F1} MB ({3:F1} MB/s)", label, mbDone, mbTotal, speed));
                                    }
                                    else
                                    {
                                        SetProgress((pStart + pEnd) * 0.5, string.Format("{0}... {1:F1} MB ({2:F1} MB/s)", label, mbDone, speed));
                                    }
                                }
                            }
                            fs.Flush();
                        }

                        FileInfo fi = new FileInfo(partPath);
                        if (!fi.Exists || fi.Length < minBytes)
                        {
                            throw new IOException("Татсан файл дутуу байна (" + (fi.Exists ? fi.Length.ToString() : "0") + " байт).");
                        }

                        if (File.Exists(destPath)) File.Delete(destPath);
                        File.Move(partPath, destPath);
                        return;
                    }
                    catch (OperationCanceledException)
                    {
                        try { if (File.Exists(partPath)) File.Delete(partPath); } catch { }
                        throw;
                    }
                    catch (Exception ex)
                    {
                        lastErr = ex;
                        try { if (File.Exists(partPath)) File.Delete(partPath); } catch { }
                        AppendLog("Таталтын анхааруулга: " + ex.Message);
                    }
                }
            }
            throw new Exception(label + " амжилтгүй боллоо: " + (lastErr != null ? lastErr.Message : "Unknown error"));
        }

        private void ExtractElectronZip(string zipPath, string installDir, CancellationToken token)
        {
            string fullRoot = Path.GetFullPath(installDir);
            if (!fullRoot.EndsWith(Path.DirectorySeparatorChar.ToString())) fullRoot += Path.DirectorySeparatorChar;

            using (ZipArchive archive = ZipFile.OpenRead(zipPath))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    token.ThrowIfCancellationRequested();
                    if (string.IsNullOrEmpty(entry.Name)) continue;
                    string norm = entry.FullName.Replace('/', '\\');
                    if (norm.EndsWith("default_app.asar", StringComparison.OrdinalIgnoreCase)) continue;

                    string targetPath = Path.GetFullPath(Path.Combine(installDir, norm));
                    if (!targetPath.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase)) continue;

                    Directory.CreateDirectory(Path.GetDirectoryName(targetPath));
                    entry.ExtractToFile(targetPath, true);
                }
            }

            string electronExe = Path.Combine(installDir, "electron.exe");
            string cutlineExe = Path.Combine(installDir, "Cutline.exe");
            string oldExe = Path.Combine(installDir, "Cutline.old.exe");
            if (File.Exists(oldExe))
            {
                try { File.Delete(oldExe); } catch { }
            }
            if (File.Exists(electronExe))
            {
                if (File.Exists(cutlineExe)) File.Delete(cutlineExe);
                File.Move(electronExe, cutlineExe);
            }
        }

        private void ExtractEmbeddedAppPayload(string installDir, CancellationToken token)
        {
            Stream resStream = Assembly.GetExecutingAssembly().GetManifestResourceStream(BuildConfig.PayloadResourceName);
            if (resStream == null)
            {
                throw new Exception("Суулгагчийн дотоод програмын багц олдсонгүй (" + BuildConfig.PayloadResourceName + ").");
            }

            string appDir = Path.Combine(installDir, "resources", "app");
            if (Directory.Exists(appDir))
            {
                try { Directory.Delete(appDir, true); } catch { }
            }
            Directory.CreateDirectory(appDir);

            string fullRoot = Path.GetFullPath(installDir);
            if (!fullRoot.EndsWith(Path.DirectorySeparatorChar.ToString())) fullRoot += Path.DirectorySeparatorChar;

            using (resStream)
            using (ZipArchive archive = new ZipArchive(resStream, ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    token.ThrowIfCancellationRequested();
                    if (string.IsNullOrEmpty(entry.Name)) continue;
                    string norm = entry.FullName.Replace('/', '\\');
                    string targetPath = Path.GetFullPath(Path.Combine(installDir, norm));
                    if (!targetPath.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase)) continue;
                    Directory.CreateDirectory(Path.GetDirectoryName(targetPath));
                    entry.ExtractToFile(targetPath, true);
                }
            }
        }

        private void ExtractFfmpegBinaries(string zipPath, string toolsDir, CancellationToken token)
        {
            bool foundFfmpeg = false;
            bool foundFfprobe = false;

            using (ZipArchive archive = ZipFile.OpenRead(zipPath))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    token.ThrowIfCancellationRequested();
                    string name = Path.GetFileName(entry.FullName);
                    if (string.Equals(name, "ffmpeg.exe", StringComparison.OrdinalIgnoreCase))
                    {
                        entry.ExtractToFile(Path.Combine(toolsDir, "ffmpeg.exe"), true);
                        foundFfmpeg = true;
                    }
                    else if (string.Equals(name, "ffprobe.exe", StringComparison.OrdinalIgnoreCase))
                    {
                        entry.ExtractToFile(Path.Combine(toolsDir, "ffprobe.exe"), true);
                        foundFfprobe = true;
                    }
                }
            }

            if (!foundFfmpeg || !foundFfprobe)
            {
                throw new Exception("FFmpeg архив дотор ffmpeg.exe эсвэл ffprobe.exe олдсонгүй.");
            }
        }

        private void InstallSafeRecapAi(string installDir, string toolsDir, string tempDir, double pStart, double pEnd, CancellationToken token)
        {
            if (IsSafeAiReady(installDir))
            {
                AppendLog("5/5 · Safe +18 AI орчин болон 7 модел аль хэдийн бэлэн байна — алгаслаа.");
                SetProgress(pEnd, "Safe +18 AI бэлэн ✓");
                return;
            }

            string resourcesDir = Path.Combine(installDir, "resources");
            string safeDir = Path.Combine(resourcesDir, "safe-recap");
            string venvDir = Path.Combine(safeDir, "venv");
            string uvPythonDir = Path.Combine(safeDir, "uv-python");
            string hfCacheDir = Path.Combine(resourcesDir, "hf");
            string hfHomeDir = Path.Combine(resourcesDir, "hf-home");
            string pyExe = Path.Combine(venvDir, "Scripts", "python.exe");
            string uvExe = Path.Combine(toolsDir, "uv.exe");

            Directory.CreateDirectory(safeDir);
            Directory.CreateDirectory(uvPythonDir);
            Directory.CreateDirectory(hfCacheDir);
            Directory.CreateDirectory(hfHomeDir);

            double pUvEnd = pStart + (pEnd - pStart) * 0.12;
            double pVenvEnd = pStart + (pEnd - pStart) * 0.45;

            // 5a. Ensure uv.exe
            if (!File.Exists(uvExe))
            {
                AppendLog("5/5 · uv суулгагч (~15 MB) татаж байна...");
                string uvZip = Path.Combine(tempDir, "uv-win64.zip");
                DownloadWithRetry(
                    new string[] { BuildConfig.UvZipUrl },
                    uvZip,
                    "Python суулгагч (uv) татаж байна",
                    pStart,
                    pUvEnd,
                    3 * 1024 * 1024,
                    token
                );
                using (ZipArchive archive = ZipFile.OpenRead(uvZip))
                {
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        if (string.Equals(Path.GetFileName(entry.FullName), "uv.exe", StringComparison.OrdinalIgnoreCase))
                        {
                            entry.ExtractToFile(uvExe, true);
                            break;
                        }
                    }
                }
                try { File.Delete(uvZip); } catch { }
                if (!File.Exists(uvExe)) throw new Exception("uv.exe задлах үед олдсонгүй.");
            }
            token.ThrowIfCancellationRequested();

            // 5b. Create standalone Python 3.12 venv + install ONNX packages
            if (!IsSafeVenvReady(installDir))
            {
                Dictionary<string, string> uvEnv = new Dictionary<string, string>();
                uvEnv["UV_PYTHON_INSTALL_DIR"] = uvPythonDir;
                uvEnv["UV_CACHE_DIR"] = Path.Combine(tempDir, "uv-cache");

                if (!File.Exists(pyExe))
                {
                    SetProgress(pUvEnd + 1, "Python 3.12 орчин автоматаар татаж үүсгэж байна...");
                    AppendLog("Python 3.12 орчин үүсгэж байна (гараар Python суулгах шаардлагагүй)...");
                    RunProcess(uvExe, "venv --managed-python --python 3.12 \"" + venvDir + "\"", safeDir, uvEnv, delegate(string line)
                    {
                        if (line.Length > 0 && (line.Contains("Downloading") || line.Contains("Using") || line.Contains("Creating")))
                            AppendLog("  " + TrimLine(line, 90));
                    }, token);
                }

                SetProgress(pUvEnd + (pVenvEnd - pUvEnd) * 0.45, "ONNX +18 болон царай таних сангууд суулгаж байна...");
                AppendLog("AI сангууд суулгаж байна (dghs-imgutils, onnxruntime, opencv, pillow)...");
                RunProcess(
                    uvExe,
                    "pip install --python \"" + pyExe + "\" dghs-imgutils onnxruntime opencv-python-headless pillow",
                    safeDir,
                    uvEnv,
                    delegate(string line)
                    {
                        if (line.Contains("Installed") || line.Contains("Downloaded") || line.Contains("Resolved"))
                            AppendLog("  " + TrimLine(line, 90));
                    },
                    token
                );

                File.WriteAllText(StateFile(installDir, "safe-venv.ready"), DateTime.UtcNow.ToString("o"), Encoding.UTF8);
                AppendLog("Python + ONNX орчин бэлэн боллоо.");
            }
            else
            {
                AppendLog("Python + ONNX орчин бэлэн байна — алгаслаа.");
            }
            SetProgress(pVenvEnd, "AI моделуудыг татаж байна (~570 MB)...");
            token.ThrowIfCancellationRequested();

            // 5c. Download HuggingFace ONNX models via safe_analyzer.py --mode warmup
            if (!IsSafeModelsReady(installDir))
            {
                string analyzerPy = Path.Combine(resourcesDir, "app", "electron", "safe_analyzer.py");
                if (!File.Exists(analyzerPy)) throw new Exception("safe_analyzer.py олдсонгүй.");

                Dictionary<string, string> pyEnv = new Dictionary<string, string>();
                pyEnv["HF_HUB_CACHE"] = hfCacheDir;
                pyEnv["HUGGINGFACE_HUB_CACHE"] = hfCacheDir;
                pyEnv["HF_HOME"] = hfHomeDir;
                pyEnv["HF_HUB_OFFLINE"] = "";
                pyEnv["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1";
                pyEnv["ORT_LOG_SEVERITY_LEVEL"] = "4";
                pyEnv["PYTHONIOENCODING"] = "utf-8";

                JavaScriptSerializer js = new JavaScriptSerializer();
                AppendLog("HuggingFace-аас 6/7 ONNX AI модел татаж байна (~570 MB)...");

                RunProcess(pyExe, "\"" + analyzerPy + "\" --mode warmup", safeDir, pyEnv, delegate(string line)
                {
                    string trimmed = line.Trim();
                    if (trimmed.StartsWith("{") && trimmed.EndsWith("}"))
                    {
                        try
                        {
                            Dictionary<string, object> obj = js.Deserialize<Dictionary<string, object>>(trimmed);
                            if (obj != null && obj.ContainsKey("type") && Convert.ToString(obj["type"]) == "progress")
                            {
                                string msg = obj.ContainsKey("message") ? Convert.ToString(obj["message"]) : "AI модел татаж байна...";
                                double pct = obj.ContainsKey("percent") ? Convert.ToDouble(obj["percent"]) : 0;
                                double mapped = pVenvEnd + (pEnd - pVenvEnd) * (Math.Max(0, Math.Min(100, pct)) / 100.0);
                                SetProgress(mapped, msg);
                                AppendLog("  " + msg);
                            }
                        }
                        catch { }
                    }
                }, token);

                File.WriteAllText(Path.Combine(hfCacheDir, ".warmup-complete"), DateTime.UtcNow.ToString("o"), Encoding.UTF8);
                AppendLog("Бүх Safe +18 AI модел амжилттай татагдлаа.");
            }
            else
            {
                AppendLog("Safe +18 AI моделууд бэлэн байна — алгаслаа.");
            }
        }

        private static string TrimLine(string s, int max)
        {
            string t = (s ?? "").Trim();
            return t.Length <= max ? t : t.Substring(0, max) + "...";
        }

        private void RunProcess(string fileName, string arguments, string workDir, Dictionary<string, string> envOverrides, Action<string> onLine, CancellationToken token)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = fileName;
            psi.Arguments = arguments;
            psi.WorkingDirectory = workDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;

            if (envOverrides != null)
            {
                foreach (KeyValuePair<string, string> kv in envOverrides)
                {
                    if (string.IsNullOrEmpty(kv.Value))
                    {
                        if (psi.EnvironmentVariables.ContainsKey(kv.Key))
                            psi.EnvironmentVariables.Remove(kv.Key);
                    }
                    else
                    {
                        psi.EnvironmentVariables[kv.Key] = kv.Value;
                    }
                }
            }

            StringBuilder stderrTail = new StringBuilder();
            using (Process proc = new Process())
            {
                proc.StartInfo = psi;
                proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data) && onLine != null) onLine(e.Data);
                };
                proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data))
                    {
                        lock (stderrTail)
                        {
                            if (stderrTail.Length > 4000) stderrTail.Remove(0, 2000);
                            stderrTail.AppendLine(e.Data);
                        }
                        if (onLine != null) onLine(e.Data);
                    }
                };

                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();

                while (!proc.WaitForExit(200))
                {
                    if (token.IsCancellationRequested)
                    {
                        try { proc.Kill(); } catch { }
                        token.ThrowIfCancellationRequested();
                    }
                }
                proc.WaitForExit();

                if (proc.ExitCode != 0)
                {
                    throw new Exception(Path.GetFileName(fileName) + " алдаатай дууслаа (код " + proc.ExitCode + "): " + stderrTail.ToString().Trim());
                }
            }
        }

        private static void CreateShortcuts(string installDir)
        {
            string exePath = Path.Combine(installDir, "Cutline.exe");
            string iconPath = Path.Combine(installDir, "icon.ico");
            string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Cutline.lnk");
            string startMenuDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Cutline");
            Directory.CreateDirectory(startMenuDir);
            string startMenuLnk = Path.Combine(startMenuDir, "Cutline.lnk");

            CreateWindowsShortcut(desktopLnk, exePath, installDir, iconPath, "Cutline Video Editor");
            CreateWindowsShortcut(startMenuLnk, exePath, installDir, iconPath, "Cutline Video Editor");
        }

        private static void CreateWindowsShortcut(string shortcutPath, string targetPath, string workingDir, string iconPath, string description)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            object shell = Activator.CreateInstance(shellType);
            try
            {
                object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
                Type scType = shortcut.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
                if (File.Exists(iconPath))
                    scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { iconPath + ",0" });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
                Marshal.FinalReleaseComObject(shortcut);
            }
            finally
            {
                Marshal.FinalReleaseComObject(shell);
            }
        }

        private static void WriteUninstallerHelper(string installDir)
        {
            string cmdPath = Path.Combine(installDir, "Uninstall-Cutline.cmd");
            string escapedPs = installDir.Replace("'", "''");
            string script =
                "@echo off\r\n" +
                "chcp 65001 > nul\r\n" +
                "echo Cutline устгаж байна...\r\n" +
                "taskkill /F /IM Cutline.exe >nul 2>&1\r\n" +
                "del /F /Q \"%USERPROFILE%\\Desktop\\Cutline.lnk\" >nul 2>&1\r\n" +
                "rmdir /S /Q \"%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Cutline\" >nul 2>&1\r\n" +
                "reg delete \"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Cutline\" /f >nul 2>&1\r\n" +
                "cd /d \"%TEMP%\"\r\n" +
                "powershell -NoProfile -WindowStyle Hidden -Command \"Start-Sleep -Seconds 2; Remove-Item -LiteralPath '" + escapedPs + "' -Recurse -Force -ErrorAction SilentlyContinue\"\r\n" +
                "exit /b 0\r\n";
            try { File.WriteAllText(cmdPath, script, new UTF8Encoding(false)); } catch { }
        }

        private static void RegisterPerUserUninstall(string installDir)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\Cutline"))
                {
                    if (key == null) return;
                    key.SetValue("DisplayName", "Cutline Video Editor");
                    key.SetValue("DisplayVersion", BuildConfig.AppVersion);
                    key.SetValue("Publisher", "Cutline");
                    key.SetValue("InstallLocation", installDir);
                    key.SetValue("DisplayIcon", Path.Combine(installDir, "icon.ico"));
                    key.SetValue("UninstallString", "\"" + Path.Combine(installDir, "Uninstall-Cutline.cmd") + "\"");
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
            catch { }
        }

        private static void LaunchInstalledApp(string installDir)
        {
            try
            {
                string exe = Path.Combine(installDir, "Cutline.exe");
                if (File.Exists(exe))
                {
                    ProcessStartInfo psi = new ProcessStartInfo(exe);
                    psi.WorkingDirectory = installDir;
                    psi.UseShellExecute = true;
                    Process.Start(psi);
                }
            }
            catch { }
        }
    }

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            // Enable TLS 1.2 & TLS 1.3 for GitHub / HuggingFace / gyan.dev downloads
            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)12288;
            }
            catch
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
            }
            ServicePointManager.DefaultConnectionLimit = 8;

            CliOptions cli = ParseArgs(args);

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (InstallerForm form = new InstallerForm(cli))
            {
                Application.Run(form);
                return form.ExitCode;
            }
        }

        private static CliOptions ParseArgs(string[] args)
        {
            CliOptions opt = new CliOptions();
            if (args == null) return opt;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i] ?? "";
                if (a.Equals("--auto", StringComparison.OrdinalIgnoreCase)) opt.AutoStart = true;
                else if (a.Equals("--no-ai", StringComparison.OrdinalIgnoreCase)) opt.SkipAi = true;
                else if (a.Equals("--no-launch", StringComparison.OrdinalIgnoreCase)) opt.NoLaunch = true;
                else if (a.Equals("--no-shortcut", StringComparison.OrdinalIgnoreCase)) opt.NoShortcut = true;
                else if (a.Equals("--dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    opt.InstallDir = args[++i];
                }
            }
            return opt;
        }
    }
}
