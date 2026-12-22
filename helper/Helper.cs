// Yukla native messaging host. Talks to the extension over stdin/stdout and runs yt-dlp / ffprobe.
// The extension never sends raw command-line arguments: every field is validated here.
using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Msg = System.Collections.Generic.Dictionary<string, object>;

static class Helper
{
    static readonly Stream Out = Console.OpenStandardOutput();
    static readonly ConcurrentDictionary<string, Process> Running = new ConcurrentDictionary<string, Process>();
    static readonly ConcurrentDictionary<string, bool> Cancelled = new ConcurrentDictionary<string, bool>();
    static readonly Dictionary<string, string> Tools = new Dictionary<string, string>();
    static readonly string[] Media = "mp4 mkv webm mov m4v flv avi ts 3gp mp3 m4a opus ogg oga aac flac wav mka jpg jpeg png webp".Split(' ');

    static JavaScriptSerializer Json() { return new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 200 }; }

    static int Main(string[] argv)
    {
        if (argv.Length > 0 && argv[0] == "--selftest") return SelfTest();
        string ini = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tools.ini");
        if (File.Exists(ini))
            foreach (var line in File.ReadAllLines(ini, Encoding.UTF8))
            {
                int i = line.IndexOf('=');
                if (i > 0) Tools[line.Substring(0, i)] = line.Substring(i + 1);
            }
        // A browser that was killed outright leaves its folder behind.
        foreach (var d in Directory.GetDirectories(Path.GetTempPath(), "yukla-*"))
            if (Directory.GetLastWriteTimeUtc(d) < DateTime.UtcNow.AddHours(-12))
                try { Directory.Delete(d, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        var stdin = Console.OpenStandardInput();
        while (true)
        {
            var head = ReadExact(stdin, 4);
            if (head == null) break;
            int len = BitConverter.ToInt32(head, 0);
            if (len <= 0 || len > 64 * 1024 * 1024) break;
            var body = ReadExact(stdin, len);
            if (body == null) break;
            var msg = Json().Deserialize<Msg>(Encoding.UTF8.GetString(body));
            if (S(msg, "cmd") == "recData") { RecData(msg); continue; } // in order, so not on its own thread
            var t = new Thread(() => Handle(msg)) { IsBackground = true };
            t.SetApartmentState(ApartmentState.STA); // the folder dialog needs STA
            t.Start();
        }
        foreach (var p in Running.Values) KillTree(p); // browser closed: leave no orphan downloads
        foreach (var r in Recs.Values) r.Close();
        foreach (var t in Temps.Keys) Wipe(t); // and no cookie files
        return 0;
    }

    static byte[] ReadExact(Stream s, int n)
    {
        var buf = new byte[n];
        for (int off = 0; off < n;)
        {
            int r = s.Read(buf, off, n - off);
            if (r <= 0) return null;
            off += r;
        }
        return buf;
    }

    static void Send(Msg m)
    {
        var b = Encoding.UTF8.GetBytes(Json().Serialize(m));
        lock (Out) { Out.Write(BitConverter.GetBytes(b.Length), 0, 4); Out.Write(b, 0, b.Length); Out.Flush(); }
    }

    // Chrome drops host messages over 1 MB, so long text goes out in parts.
    static void SendText(string id, string text, Msg final)
    {
        for (int i = 0; i < text.Length; i += 120000)
            Send(new Msg { { "id", id }, { "part", text.Substring(i, Math.Min(120000, text.Length - i)) } });
        final["id"] = id; final["ok"] = true;
        Send(final);
    }

    static string S(Msg m, string k) { object v; return m.TryGetValue(k, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : ""; }
    static bool B(Msg m, string k) { object v; return m.TryGetValue(k, out v) && v is bool && (bool)v; }

    static void Handle(Msg m)
    {
        string id = S(m, "id");
        try
        {
            switch (S(m, "cmd"))
            {
                case "hello": Hello(id); break;
                case "probe": Probe(id, m); break;
                case "subs": Subs(id, m); break;
                case "download": Download(id, m); break;
                case "cancel":
                    Rec rec;
                    if (Recs.TryRemove(S(m, "target"), out rec)) { rec.Close(); Wipe(rec.Dir); throw new Relay(S(m, "target"), S(m, "reason") == "" ? "CANCELLED" : S(m, "reason"), id); }
                    Cancelled[S(m, "target")] = true;
                    Process p;
                    if (Running.TryGetValue(S(m, "target"), out p)) KillTree(p);
                    Send(new Msg { { "id", id }, { "ok", true } });
                    break;
                case "record":
                    var r = new Rec { Dir = Path.Combine(Path.GetTempPath(), "yukla-" + Guid.NewGuid().ToString("N")), Request = m };
                    Temps[r.Dir] = true;
                    Directory.CreateDirectory(r.Dir);
                    Recs[id] = r;
                    Send(new Msg { { "id", id }, { "event", "ready" } }); // the final answer comes from recEnd
                    break;
                case "recEnd": RecEnd(m); Send(new Msg { { "id", id }, { "ok", true } }); break;
                case "pickFolder":
                    using (var top = new Form { TopMost = true, ShowInTaskbar = false })
                    using (var d = new FolderBrowserDialog { Description = S(m, "title"), SelectedPath = Folder(m) })
                        Send(new Msg { { "id", id }, { "ok", true }, { "folder", d.ShowDialog(top) == DialogResult.OK ? d.SelectedPath : "" } });
                    break;
                case "open": case "reveal":
                    OpenFile(S(m, "path"), S(m, "cmd") == "reveal");
                    Send(new Msg { { "id", id }, { "ok", true } });
                    break;
                case "move":
                    Send(new Msg { { "id", id }, { "ok", true }, { "path", MoveFile(S(m, "path"), Folder(m), S(m, "name")) } });
                    break;
                case "update":
                    var o = new StringBuilder();
                    string err;
                    int code = Run(id, Tool("ytdlp", "yt-dlp"), new List<string> { "-U" }, l => o.AppendLine(l), out err);
                    if (code != 0) throw new Exception(LastError(err));
                    Send(new Msg { { "id", id }, { "ok", true }, { "text", o.ToString().Trim() } });
                    break;
                default: throw new Exception("Unknown command");
            }
        }
        catch (Relay e)
        {
            Send(new Msg { { "id", e.Target }, { "ok", false }, { "error", e.Message } });
            Send(new Msg { { "id", id }, { "ok", true } });
        }
        catch (Exception e) { Send(new Msg { { "id", id }, { "ok", false }, { "error", e.Message } }); }
    }

    static string Tool(string key, string fallback) { string v; return Tools.TryGetValue(key, out v) && File.Exists(v) ? v : fallback; }

    /// <summary>Move a file the browser saved into the user's folder, under name ("a/b/c.cbz"). Never replaces a file.</summary>
    static string MoveFile(string from, string folder, string name)
    {
        string root = Path.GetFullPath(folder).TrimEnd('\\') + "\\", to = Path.GetFullPath(Path.Combine(root, name.Replace('/', '\\')));
        if (!to.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new Exception("Bad name");
        if (string.Equals(from, to, StringComparison.OrdinalIgnoreCase)) return from;
        Directory.CreateDirectory(Path.GetDirectoryName(to));
        string free = to;
        for (int n = 1; File.Exists(free); n++) free = Path.Combine(Path.GetDirectoryName(to), Path.GetFileNameWithoutExtension(to) + " (" + n + ")" + Path.GetExtension(to));
        File.Move(from, free);
        return free;
    }

    static void Hello(string id)
    {
        string v = "", err;
        Run(id, Tool("ytdlp", "yt-dlp"), new List<string> { "--version" }, l => v = l, out err);
        Send(new Msg { { "id", id }, { "ok", true }, { "version", 2 }, { "ytdlp", v }, { "folder", Downloads() } });
    }

    // ---- validation ----

    static string Url(string u)
    {
        Uri x;
        if (!Uri.TryCreate(u, UriKind.Absolute, out x) || (x.Scheme != "http" && x.Scheme != "https")) throw new Exception("Bad URL");
        return x.AbsoluteUri;
    }
    static string Header(string v) { return Regex.Replace(v, @"[\x00-\x1f\x7f]", ""); }
    static string OneOf(string v, string allowed)
    {
        if (!allowed.Split(' ').Contains(v)) throw new Exception("Bad value: " + v);
        return v;
    }
    static string FormatSpec(string f)
    {
        if (!Regex.IsMatch(f, @"^[A-Za-z0-9_(][\w\-.+\[\]<>=/()*:,!^$~|{} @]*$")) throw new Exception("Bad format");
        return f;
    }
    // Text that goes into an output template: legal in a file name, and '%' is escaped.
    static string FileText(string t, int max)
    {
        t = Regex.Replace(t, "[\\s\\x00-\\x1f\\\\/:*?\"<>|]+", " ").Trim(' ', '.');
        if (t.Length > max) t = t.Substring(0, char.IsHighSurrogate(t[max - 1]) ? max - 1 : max).Trim();
        return t.Replace("%", "%%");
    }
    static string Folder(Msg m)
    {
        string f = S(m, "folder");
        return f != "" && Path.IsPathRooted(f) && Directory.Exists(f) ? f : Downloads();
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid id, uint flags, IntPtr token, out IntPtr path);
    static string Downloads()
    {
        IntPtr p;
        if (SHGetKnownFolderPath(new Guid("374DE290-123F-4565-9164-39C4925E467B"), 0, IntPtr.Zero, out p) != 0)
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
        string s = Marshal.PtrToStringUni(p);
        Marshal.FreeCoTaskMem(p);
        return s;
    }

    static void OpenFile(string path, bool reveal)
    {
        // Only media files: this must never become a way to launch programs.
        if (!Path.IsPathRooted(path) || !Media.Contains(Path.GetExtension(path).TrimStart('.').ToLowerInvariant())) throw new Exception("Bad path");
        if (!File.Exists(path)) throw new Exception("FILE_MISSING");
        if (reveal) Process.Start("explorer.exe", "/select,\"" + path + "\"");
        else Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
    }

    // ---- processes ----

    // Windows argv quoting (CommandLineToArgvW rules).
    static string Quote(string a)
    {
        if (a != "" && a.IndexOfAny(new[] { ' ', '\t', '"', '\n' }) < 0) return a;
        var sb = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in a)
        {
            if (c == '\\') { slashes++; continue; }
            sb.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            slashes = 0;
            sb.Append(c);
        }
        return sb.Append('\\', slashes * 2).Append('"').ToString();
    }

    static int Run(string id, string exe, List<string> args, Action<string> onLine, out string stderr, int limitMs = Timeout.Infinite)
    {
        var psi = new ProcessStartInfo(exe, string.Join(" ", args.Select(Quote)))
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        psi.EnvironmentVariables["PYTHONUTF8"] = "1";
        psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
        var err = new StringBuilder();
        using (var p = Process.Start(psi))
        {
            p.StandardInput.Close();
            Running[id] = p;
            if (Cancelled.ContainsKey(id)) KillTree(p);
            using (new System.Threading.Timer(_ => KillTree(p), null, limitMs, Timeout.Infinite))
            try
            {
                p.ErrorDataReceived += (s, e) => { if (e.Data != null && err.Length < 100000) lock (err) err.AppendLine(e.Data); };
                p.BeginErrorReadLine();
                string line;
                while ((line = p.StandardOutput.ReadLine()) != null) onLine(line);
                p.WaitForExit();
            }
            finally { Process x; Running.TryRemove(id, out x); }
            lock (err) stderr = err.ToString();
            return p.ExitCode;
        }
    }

    static void KillTree(Process p)
    {
        try { Process.Start(new ProcessStartInfo("taskkill", "/T /F /PID " + p.Id) { UseShellExecute = false, CreateNoWindow = true }).WaitForExit(5000); }
        catch (Exception) { /* already gone */ }
    }

    static string LastError(string stderr)
    {
        var lines = stderr.Split('\n').Select(l => l.Trim()).Where(l => l != "").ToList();
        return lines.LastOrDefault(l => l.StartsWith("ERROR")) ?? lines.LastOrDefault() ?? "yt-dlp stopped without a message";
    }

    // ---- yt-dlp ----

    // Arguments shared by every yt-dlp call. tmp holds the cookie file and is deleted by the caller.
    static List<string> Common(Msg m, string tmp)
    {
        var a = new List<string> { "--ignore-config", "--encoding", "utf-8", "--socket-timeout", "25", "--retries", "5",
            "--extractor-args", "generic:impersonate" };
        if (Tools.ContainsKey("js")) { a.Add("--js-runtimes"); a.Add(Tools["js"]); }
        string ff = Tool("ffmpeg", "");
        if (ff != "") { a.Add("--ffmpeg-location"); a.Add(Path.GetDirectoryName(ff)); }
        if (S(m, "referer") != "") { a.Add("--referer"); a.Add(Url(S(m, "referer"))); }
        if (S(m, "origin") != "") { a.Add("--add-headers"); a.Add("Origin:" + Header(S(m, "origin"))); }
        if (S(m, "ua") != "") { a.Add("--user-agent"); a.Add(Header(S(m, "ua"))); }
        object c;
        var list = m.TryGetValue("cookies", out c) ? c as ArrayList : null;
        if (list != null && list.Count > 0)
        {
            var sb = new StringBuilder("# Netscape HTTP Cookie File\n");
            foreach (Msg k in list)
            {
                string domain = Header(S(k, "domain"));
                long exp; long.TryParse(S(k, "expires"), out exp);
                sb.Append(string.Join("\t", domain, domain.StartsWith(".") ? "TRUE" : "FALSE", Header(S(k, "path")),
                    B(k, "secure") ? "TRUE" : "FALSE", exp, Header(S(k, "name")), Header(S(k, "value")))).Append('\n');
            }
            string file = Path.Combine(tmp, "cookies.txt");
            File.WriteAllText(file, sb.ToString(), new UTF8Encoding(false));
            a.Add("--cookies"); a.Add(file);
        }
        return a;
    }

    static readonly ConcurrentDictionary<string, bool> Temps = new ConcurrentDictionary<string, bool>();

    static void Wipe(string tmp)
    {
        // A process that was just killed can hold its files for a moment.
        for (int i = 0; i < 20 && Directory.Exists(tmp); i++)
            try { Directory.Delete(tmp, true); }
            catch (IOException) { Thread.Sleep(100); }
            catch (UnauthorizedAccessException) { Thread.Sleep(100); }
        bool x;
        Temps.TryRemove(tmp, out x);
    }

    static T WithTemp<T>(Func<string, T> f)
    {
        string tmp = Path.Combine(Path.GetTempPath(), "yukla-" + Guid.NewGuid().ToString("N"));
        Temps[tmp] = true;
        Directory.CreateDirectory(tmp);
        try { return f(tmp); }
        finally { Wipe(tmp); }
    }

    static int Item(Msg m) { int n; return int.TryParse(S(m, "item"), out n) && n > 0 ? n : 1; }

    static void Probe(string id, Msg m)
    {
        string url = Url(S(m, "url")), json = "", err = "";
        WithTemp(tmp =>
        {
            var a = Common(m, tmp);
            a.AddRange(new[] { "-J", "--no-playlist", "--playlist-items", Item(m).ToString(), "--", url });
            return Run(id, Tool("ytdlp", "yt-dlp"), a, l => { if (l.StartsWith("{")) json = l; }, out err);
        });
        if (json == "") throw new Exception(LastError(err));
        var info = Json().Deserialize<Msg>(json);
        object count = null;
        if (info.ContainsKey("entries"))
        {
            info.TryGetValue("playlist_count", out count);
            var entries = info["entries"] as ArrayList;
            var first = entries == null ? null : entries.OfType<Msg>().FirstOrDefault();
            if (first == null) throw new Exception(err.Contains("ERROR") ? LastError(err) : "ERROR: No video formats found");
            info = first;
        }
        var formats = info.ContainsKey("formats") && info["formats"] != null ? ((ArrayList)info["formats"]).OfType<Msg>().ToList() : new List<Msg> { info };
        if (formats.Count == 1 && S(formats[0], "tbr") == "") FillFromFfprobe(id, m, info, formats[0]);
        var keep = "format_id ext width height fps vcodec acodec tbr vbr abr filesize filesize_approx protocol language language_preference dynamic_range format_note has_drm".Split(' ');
        var outFormats = formats.Select(f => keep.Where(k => f.ContainsKey(k) && f[k] != null).ToDictionary(k => k, k => f[k])).ToList();
        Send(new Msg {
            { "id", id }, { "ok", true }, { "title", S(info, "title") }, { "uploader", S(info, "uploader") }, { "extractor", S(info, "extractor_key") },
            { "duration", info.ContainsKey("duration") ? info["duration"] : null }, { "live", B(info, "is_live") },
            { "thumbnail", S(info, "thumbnail") }, { "count", count }, { "formats", outFormats }, { "chapters", info.ContainsKey("chapters") ? info["chapters"] : null },
            { "subs", SubList(info, "subtitles") }, { "autoSubs", SubList(info, "automatic_captions") } });
    }

    static List<Msg> SubList(Msg info, string key)
    {
        object v;
        var d = info.TryGetValue(key, out v) ? v as Msg : null;
        if (d == null) return new List<Msg>();
        return d.Where(k => k.Key != "live_chat" && k.Key != "danmaku" && k.Key != "rechat").Select(k =>
        {
            var first = k.Value as ArrayList;
            var f = first != null && first.Count > 0 ? first[0] as Msg : null;
            return new Msg { { "lang", k.Key }, { "name", f == null ? "" : S(f, "name") } };
        }).ToList();
    }

    // A plain file link carries no bitrate or resolution, so read them from the file itself.
    static void FillFromFfprobe(string id, Msg m, Msg info, Msg f)
    {
        string url = S(f, "url"), err;
        if (!Regex.IsMatch(url, "^https?://")) return;
        var a = new List<string> { "-v", "error", "-rw_timeout", "15000000", "-print_format", "json", "-show_format", "-show_streams" };
        object hv;
        var sent = f.TryGetValue("http_headers", out hv) && hv is Msg ? (Msg)hv : new Msg();
        string referer = S(m, "referer") != "" ? S(m, "referer") : S(sent, "Referer");
        string h = referer == "" ? "" : "Referer: " + Url(referer) + "\r\n";
        if (h != "") { a.Add("-headers"); a.Add(h); }
        if (S(m, "ua") != "") { a.Add("-user_agent"); a.Add(Header(S(m, "ua"))); }
        var measure = new List<string>(a);
        a.Add(url);
        var sb = new StringBuilder();
        string probe = FfTool("ffprobe");
        try { if (Run(id, probe, a, l => sb.Append(l), out err, 15000) != 0) return; }
        catch (System.ComponentModel.Win32Exception) { return; } // no ffprobe: the row just shows no bitrate
        var r = Json().Deserialize<Msg>(sb.ToString());
        var fmt = r["format"] as Msg;
        Func<Msg, double> kbps = x => { double n; return double.TryParse(S(x, "bit_rate"), NumberStyles.Any, CultureInfo.InvariantCulture, out n) ? n / 1000 : 0; };
        bool playlist = S(f, "protocol").Contains("m3u8") || S(f, "protocol").Contains("dash");
        if (playlist) { double k = Measure(id, probe, measure, url); if (k > 0) f["tbr"] = k; } // ffprobe would report the size of the playlist text
        else if (kbps(fmt) > 0) f["tbr"] = kbps(fmt);
        double dur, size;
        if (double.TryParse(S(fmt, "duration"), NumberStyles.Any, CultureInfo.InvariantCulture, out dur)) info["duration"] = dur;
        if (!playlist && double.TryParse(S(fmt, "size"), NumberStyles.Any, CultureInfo.InvariantCulture, out size)) f["filesize"] = size;
        f["vcodec"] = "none"; f["acodec"] = "none";
        foreach (Msg s in ((ArrayList)r["streams"]).OfType<Msg>())
        {
            if (S(s, "codec_type") == "audio") { f["acodec"] = S(s, "codec_name"); if (kbps(s) > 0) f["abr"] = kbps(s); }
            if (S(s, "codec_type") != "video" || S(s, "codec_name") == "mjpeg" || S(s, "codec_name") == "png") continue;
            f["vcodec"] = S(s, "codec_name"); f["width"] = s["width"]; f["height"] = s["height"];
            if (kbps(s) > 0) f["vbr"] = kbps(s);
            var fr = S(s, "avg_frame_rate").Split('/');
            double n, d;
            if (fr.Length == 2 && double.TryParse(fr[0], out n) && double.TryParse(fr[1], out d) && d > 0) f["fps"] = Math.Round(n / d, 2);
        }
    }

    // Real bitrate of a stream that declares none: bytes in its first 10 seconds.
    static double Measure(string id, string probe, List<string> common, string url)
    {
        var a = common.Take(4).ToList(); // -v error -rw_timeout N
        a.AddRange(common.Skip(8)); // the headers, without the json output options
        a.AddRange(new[] { "-read_intervals", "%+10", "-show_entries", "packet=pts_time,size", "-of", "csv=p=0", url });
        double bytes = 0, min = double.MaxValue, max = 0;
        string err;
        Run(id, probe, a, l =>
        {
            var p = l.Split(',');
            double t, n;
            if (p.Length < 2 || !double.TryParse(p[1], NumberStyles.Any, CultureInfo.InvariantCulture, out n)) return;
            bytes += n;
            if (double.TryParse(p[0], NumberStyles.Any, CultureInfo.InvariantCulture, out t)) { min = Math.Min(min, t); max = Math.Max(max, t); }
        }, out err, 12000); // a slow stream is judged by what arrived
        return max - min > 1 ? bytes * 8 / 1000 / (max - min) : 0;
    }

    static void Subs(string id, Msg m)
    {
        string url = Url(S(m, "url")), lang = S(m, "lang");
        if (!Regex.IsMatch(lang, @"^[\w\-.() ]{1,60}$")) throw new Exception("Bad language");
        WithTemp(tmp =>
        {
            var a = Common(m, tmp);
            a.AddRange(new[] { "--no-playlist", "--playlist-items", Item(m).ToString(), "--skip-download", B(m, "auto") ? "--write-auto-subs" : "--write-subs",
                "--sub-langs", "^" + Regex.Escape(lang).Replace("\\ ", " ") + "$", "--sub-format", "json3/srt/vtt/ttml/ass/best", "-o", Path.Combine(tmp.Replace("%", "%%"), "s.%(ext)s"), "--", url });
            string err;
            Run(id, Tool("ytdlp", "yt-dlp"), a, l => { }, out err);
            var file = Directory.GetFiles(tmp).FirstOrDefault(f => !f.EndsWith("cookies.txt"));
            if (file == null) throw new Exception(LastError(err));
            SendText(id, File.ReadAllText(file, Encoding.UTF8), new Msg { { "ext", Path.GetExtension(file).TrimStart('.') } });
            return 0;
        });
    }

    static string Seconds(string v)
    {
        double d;
        if (!double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out d) || d < 0 || d > 1e7) throw new Exception("Bad time");
        return d.ToString("0.###", CultureInfo.InvariantCulture);
    }

    static List<string> DownloadArgs(Msg m)
    {
        var a = new List<string> { "--newline", "--progress", "--no-simulate", "--windows-filenames", "--concurrent-fragments", "8", "--no-mtime",
            "--progress-template", "download:YD|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(info.vcodec)s|%(progress.fragment_index)s|%(progress.fragment_count)s",
            "--progress-template", "postprocess:YP|%(progress.postprocessor)s",
            "--print", "before_dl:YT|%(title)s", "--print", "after_move:YF|%(filepath)s", "-P", Folder(m) };
        string container = S(m, "container");
        bool audio = B(m, "audioOnly"), list = B(m, "playlist");
        a.Add("-f"); a.Add(FormatSpec(S(m, "format")));
        a.Add("-S"); a.Add("lang,quality,res,fps,hdr:12,br"); // among equals the higher bitrate wins, not the newer codec
        if (audio)
        {
            a.Add("-x"); a.Add("--audio-format"); a.Add(OneOf(container, "best mp3 m4a opus flac wav"));
            a.Add("--audio-quality"); a.Add(container == "mp3" ? "320K" : "0");
        }
        else
        {
            OneOf(container, "mp4 mkv webm mov");
            a.AddRange(new[] { "--merge-output-format", container, "--remux-video", container }); // remux only, never re-encode
        }
        if (B(m, "metadata"))
        {
            a.Add("--embed-metadata");
            a.Add("--ppa"); a.Add("Metadata+ffmpeg_o:-metadata creation_time=" + Now()); // without it players show the year 1904
            if (container != "webm" && container != "wav" && container != "mov") a.Add("--embed-thumbnail");
        }
        string rate = S(m, "rate");
        if (rate != "" && rate != "0")
        {
            if (!Regex.IsMatch(rate, @"^\d{1,6}[KM]$")) throw new Exception("Bad speed");
            a.Add("--limit-rate"); a.Add(rate);
            a[a.IndexOf("--concurrent-fragments") + 1] = "1"; // the limit holds for each connection
        }
        bool whole = S(m, "from") == "" && S(m, "to") == "";
        if (B(m, "sponsor") && whole) { a.Add("--sponsorblock-remove"); a.Add("sponsor,selfpromo,interaction"); }
        string lang = S(m, "subLang");
        if (!audio && lang != "")
        {
            if (!Regex.IsMatch(lang, @"^[\w\-.() ]{1,60}(,[\w\-.() ]{1,60}){0,9}$")) throw new Exception("Bad language");
            a.Add("--write-subs"); // the author's track wins when a language has both
            if (B(m, "subAuto")) a.Add("--write-auto-subs");
            a.AddRange(new[] { "--sub-langs", string.Join(",", lang.Split(',').Select(l => "^" + Regex.Escape(l).Replace("\\ ", " ") + "$")), "--embed-subs", "--compat-options", "no-keep-subs" });
        }
        string cut = "";
        if (S(m, "from") != "" || S(m, "to") != "")
        {
            string from = S(m, "from") == "" ? "0" : Seconds(S(m, "from")), to = S(m, "to") == "" ? "inf" : Seconds(S(m, "to"));
            a.Add("--download-sections"); a.Add("*" + from + "-" + to);
            cut = " (" + from + "-" + (to == "inf" ? "end" : to) + ")";
        }
        string title = FileText(S(m, "title"), 150), tag = FileText(S(m, "tag"), 40);
        string name = title == "" ? (B(m, "author") ? "%(uploader&{} - |)s" : "") + "%(title).150B" + (B(m, "named") ? " [%(id).40B]" : "") : title; // links pasted together may share a title
        if (list) { a.Add("--yes-playlist"); name = "%(playlist_title,playlist_id|Playlist).80B/%(playlist_index)03d - %(title).140B"; }
        else a.AddRange(new[] { "--no-playlist", "--playlist-items", Item(m).ToString() });
        // "auto": the site may hand out another version than the one listed, so the name tells what was really taken.
        a.Add("-o"); a.Add(name + (tag == "auto" && !list ? "%(height& [{}p|)s%(vbr,tbr& {:.0f}k|)s%(height&]|)s" : tag == "" || list ? "%(height& [{}p]|)s" : " [" + tag + "]") + cut + ".%(ext)s");
        if (B(m, "parts") && whole && !list) { a.Add("--split-chapters"); a.Add("-o"); a.Add("chapter:" + name + "/%(section_number)02d - %(section_title).120B.%(ext)s"); }
        return a;
    }

    static void Download(string id, Msg m)
    {
        string url = Url(S(m, "url")), file = "", err = "";
        int files = 0;
        long last = 0;
        int code = WithTemp(tmp =>
        {
            var a = Common(m, tmp);
            a.AddRange(DownloadArgs(m));
            a.Add("--"); a.Add(url);
            return Run(id, Tool("ytdlp", "yt-dlp"), a, line =>
            {
                if (line.StartsWith("YF|")) { file = line.Substring(3); files++; }
                else if (line.StartsWith("YT|")) Send(new Msg { { "id", id }, { "event", "title" }, { "title", line.Substring(3) } });
                else if (line.StartsWith("YP|")) Send(new Msg { { "id", id }, { "event", "post" } });
                else if (line.StartsWith("YD|") && Environment.TickCount - last > 400)
                {
                    last = Environment.TickCount;
                    var p = line.Split('|');
                    if (p.Length < 9) return;
                    Send(new Msg { { "id", id }, { "event", "progress" }, { "done", Num(p[1]) }, { "total", Num(p[2]) ?? Num(p[3]) },
                        { "speed", Num(p[4]) }, { "eta", Num(p[5]) }, { "audio", p[6] == "none" }, { "frag", Num(p[7]) }, { "frags", Num(p[8]) } });
                }
            }, out err);
        });
        bool x;
        if (Cancelled.TryRemove(id, out x)) throw new Exception("CANCELLED");
        if (code != 0 && file == "") throw new Exception(LastError(err));
        Send(new Msg { { "id", id }, { "ok", true }, { "file", file }, { "files", files },
            { "size", file != "" && File.Exists(file) ? (object)new FileInfo(file).Length : null },
            { "warning", code != 0 ? LastError(err) : "" } });
    }

    static object Num(string s) { double d; return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out d) ? (object)d : null; }

    // ---- capture: media copied from the page's player ----

    class Relay : Exception { public string Target; public Relay(string target, string error, string id) : base(error) { Target = target; } }
    class Rec
    {
        public string Dir; public Msg Request; public string Error;
        public readonly Dictionary<int, FileStream> Files = new Dictionary<int, FileStream>();
        public string Name(int track) { return Path.Combine(Dir, "t" + track); }
        public void Close() { lock (Files) { foreach (var f in Files.Values) f.Dispose(); Files.Clear(); Error = "closed"; } }
    }
    static readonly ConcurrentDictionary<string, Rec> Recs = new ConcurrentDictionary<string, Rec>();

    static void RecData(Msg m)
    {
        Rec r;
        int track;
        if (!Recs.TryGetValue(S(m, "target"), out r) || !int.TryParse(S(m, "track"), out track) || track < 0 || track > 200) return;
        lock (r.Files)
        {
            if (r.Error != null) return;
            try
            {
                FileStream f;
                if (!r.Files.TryGetValue(track, out f)) r.Files[track] = f = File.Create(r.Name(track));
                var b = Convert.FromBase64String(S(m, "data"));
                f.Write(b, 0, b.Length);
            }
            catch (Exception e) { r.Error = e.Message; } // reported when the capture ends
        }
    }

    static void RecEnd(Msg m)
    {
        string id = S(m, "target");
        Rec r;
        if (!Recs.TryRemove(id, out r)) return;
        try
        {
            string error = r.Error;
            r.Close();
            if (error != null) throw new Exception(error);
            var q = r.Request;
            bool audioOnly = B(q, "audioOnly");
            string video = r.Name(int.Parse(S(m, "video"))), audio = r.Name(int.Parse(S(m, "audio")));
            bool hasAudio = File.Exists(audio), hasVideo = File.Exists(video);
            if (!hasVideo && !hasAudio) throw new Exception("NOPLAYER");
            string container = S(q, "container"), made = "", err = "";
            var tries = audioOnly ? new[] { OneOf(container, "best mp3 m4a opus flac wav") } : new[] { OneOf(container, "mp4 mkv webm mov"), "mkv" }; // mkv holds every codec
            foreach (var c in tries)
            {
                string ext = c == "best" ? "mka" : c, codec = c;
                string src = hasAudio ? audio : video;
                if (c == "best") { codec = "copy"; string k = Codec(id, src); ext = k == "opus" ? "opus" : k == "aac" ? "m4a" : "mka"; }
                var a = new List<string> { "-v", "error", "-y" };
                if (audioOnly)
                {
                    a.AddRange(new[] { "-i", src, "-vn", "-c:a" });
                    a.AddRange(codec == "mp3" ? new[] { "libmp3lame", "-b:a", "320k" } : codec == "m4a" ? (Codec(id, src) == "aac" ? new[] { "copy" } : new[] { "aac", "-b:a", "256k" })
                        : codec == "opus" ? (Codec(id, src) == "opus" ? new[] { "copy" } : new[] { "libopus", "-b:a", "192k" }) : codec == "wav" ? new[] { "pcm_s16le" } : new[] { codec });
                }
                else
                {
                    if (hasVideo) { a.Add("-i"); a.Add(video); }
                    if (hasAudio) { a.Add("-i"); a.Add(audio); }
                    a.AddRange(new[] { "-c", "copy" });
                    if (c == "mp4" || c == "mov") { a.Add("-movflags"); a.Add("+faststart"); }
                }
                made = Path.Combine(r.Dir, "out." + ext);
                a.AddRange(new[] { "-metadata", "creation_time=" + Now() });
                a.Add(made);
                if (Run(id, FfTool("ffmpeg"), a, l => { }, out err) == 0) { err = ""; break; }
            }
            if (err != "") throw new Exception(LastError(err));
            // Never hand over a file with a hole in it.
            double want = double.Parse(Seconds(S(m, "duration")), CultureInfo.InvariantCulture), got = 0;
            Run(id, FfTool("ffprobe"), new List<string> { "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", made },
                l => double.TryParse(l, NumberStyles.Any, CultureInfo.InvariantCulture, out got), out err);
            int packets = 0;
            double last = -1, hole = 0;
            Run(id, FfTool("ffprobe"), new List<string> { "-v", "error", "-select_streams", audioOnly || !hasVideo ? "a:0" : "v:0", "-show_entries", "packet=dts_time", "-of", "csv=p=0", made }, l =>
            {
                double t;
                if (!double.TryParse(l.TrimEnd(','), NumberStyles.Any, CultureInfo.InvariantCulture, out t)) return;
                hole = Math.Max(hole, packets++ == 0 ? t : t - last);
                last = t;
            }, out err);
            if (Math.Abs(want - got) > Math.Max(2, want * 0.01) || hole > 3) throw new Exception("INCOMPLETE");
            string name = FileText(S(q, "title"), 150).Replace("%%", "%"), tag = FileText(S(q, "tag"), 40);
            if (name == "") name = "Video";
            string stem = Path.Combine(Folder(q), name + (tag == "" ? "" : " [" + tag + "]")), extn = Path.GetExtension(made), dest = stem + extn;
            for (int i = 2; File.Exists(dest); i++) dest = stem + " (" + i + ")" + extn;
            File.Move(made, dest);
            Send(new Msg { { "id", id }, { "ok", true }, { "file", dest }, { "files", 1 }, { "size", new FileInfo(dest).Length }, { "warning", "" } });
        }
        catch (Exception e) { bool x; Send(new Msg { { "id", id }, { "ok", false }, { "error", Cancelled.TryRemove(id, out x) ? "CANCELLED" : e.Message } }); }
        finally { Wipe(r.Dir); }
    }

    static string Now() { return DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture); }
    static string FfTool(string name) { return Tool("ffmpeg", "") == "" ? name : Path.Combine(Path.GetDirectoryName(Tools["ffmpeg"]), name + ".exe"); }
    static string Codec(string id, string file)
    {
        string c = "", err;
        Run(id, FfTool("ffprobe"), new List<string> { "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", file }, l => { if (l != "") c = l.Trim(',', ' '); }, out err);
        return c;
    }

    // ---- self test ----

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CommandLineToArgvW(string cmd, out int n);
    static void Check(bool ok, string what) { if (!ok) throw new Exception("FAILED: " + what); }
    static bool Throws(Action f) { try { f(); return false; } catch (Exception) { return true; } }

    static int SelfTest()
    {
        foreach (var s in new[] { "plain", "", "a b", "say \"hi\"", @"C:\dir with space\", @"a\\""b", "Referer: x\r\n" })
        {
            int n;
            var p = CommandLineToArgvW("x.exe " + Quote(s), out n);
            Check(n == 2 && Marshal.PtrToStringUni(Marshal.ReadIntPtr(p, IntPtr.Size)) == s, "quote " + s);
        }
        Check(FileText("a/b: 100% \"x\"?", 50) == "a b 100%% x", "file text");
        Check(Throws(() => Url("file:///c:/x")), "file url"); Check(Throws(() => Url("--exec calc")), "option as url");
        Check(Throws(() => FormatSpec("--exec")), "option as format"); FormatSpec("137+ba[ext=m4a]/137+ba/137"); FormatSpec("bv*[height<=1080]+ba/b");
        Check(Throws(() => OpenFile(@"C:\Windows\System32\calc.exe", false)), "open exe");
        Check(Throws(() => Seconds("1;x")), "time");
        var args = DownloadArgs(new Msg { { "format", "b" }, { "container", "mp4" }, { "title", "t" }, { "tag", "720p" }, { "from", "5" } });
        Check(args.Last() == "t [720p] (5-end).%(ext)s", "name " + args.Last());
        Check(DownloadArgs(new Msg { { "format", "b" }, { "container", "mp4" }, { "title", "t" }, { "tag", "auto" } }).Contains("t%(height& [{}p|)s%(vbr,tbr& {:.0f}k|)s%(height&]|)s.%(ext)s"), "real name");
        var more = DownloadArgs(new Msg { { "format", "b" }, { "container", "mp4" }, { "title", "t" }, { "rate", "2M" }, { "sponsor", true }, { "parts", true } });
        Check(more.Contains("2M") && more[more.IndexOf("--concurrent-fragments") + 1] == "1" && more.Contains("--sponsorblock-remove") && more.Last().StartsWith("chapter:t/"), "speed, sponsors, chapters");
        Check(!DownloadArgs(new Msg { { "format", "b" }, { "container", "mp4" }, { "sponsor", true }, { "parts", true }, { "from", "5" } }).Any(x => x.Contains("sponsorblock") || x.Contains("split")), "a cut piece stays as it is");
        Check(Throws(() => DownloadArgs(new Msg { { "format", "b" }, { "container", "mp4" }, { "rate", "2M --exec x" } })), "bad speed");
        Check(Throws(() => DownloadArgs(new Msg { { "format", "b" }, { "container", "exe" } })), "container");
        Check(DownloadArgs(new Msg { { "format", "b" }, { "container", "mp4" }, { "subLang", "uz,en-US" } }).Contains("^uz$,^en-US$"), "sub langs");
        Check(Throws(() => DownloadArgs(new Msg { { "format", "b" }, { "container", "mp4" }, { "subLang", "uz,--exec x;y" } })), "bad sub langs");
        Console.WriteLine("helper self-test ok");
        return 0;
    }
}
