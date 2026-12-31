// App-local Windows Python launcher. No global PATH, interpreter, or terminal settings are changed.
// Build: csc /target:winexe /optimize+ /out:python.exe python_console_bridge.cs
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

[assembly: AssemblyTitle("Xidian Replay Hub Python bridge")]
[assembly: AssemblyProduct("Xidian Replay Hub Python bridge")]
[assembly: AssemblyVersion("1.0.0.0")]

internal static class PythonConsoleBridge
{
    const uint CREATE_NO_WINDOW = 0x08000000, CREATE_SUSPENDED = 4, STARTF_USESTDHANDLES = 0x100;
    const uint DUPLICATE_SAME_ACCESS = 2, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    static readonly IntPtr InvalidHandle = new IntPtr(-1);

    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct StartupInfo {
        public uint cb; public string lpReserved, lpDesktop, lpTitle;
        public uint dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public ushort wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public uint processId, threadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes { public uint length; public IntPtr securityDescriptor; [MarshalAs(UnmanagedType.Bool)] public bool inherit; }
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimit {
        public long perProcessUserTime, perJobUserTime; public uint limitFlags;
        public UIntPtr minWorkingSet, maxWorkingSet; public uint activeProcessLimit;
        public UIntPtr affinity; public uint priorityClass, schedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimit {
        public BasicLimit basic; public ulong readOperations, writeOperations, otherOperations, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemoryLimit, jobMemoryLimit, peakProcessMemoryUsed, peakJobMemoryUsed;
    }
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr GetStdHandle(int n);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess, out IntPtr target, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFile(string name, uint access, uint share, ref SecurityAttributes sa, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string application, StringBuilder command, IntPtr processAttrs, IntPtr threadAttrs, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimit info, uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static bool Valid(IntPtr h) { return h != IntPtr.Zero && h != InvalidHandle; }
    static void Close(IntPtr h) { if (Valid(h)) CloseHandle(h); }
    static IntPtr Std(int number, uint access) {
        IntPtr h = GetStdHandle(number), copy;
        if (Valid(h) && DuplicateHandle(GetCurrentProcess(), h, GetCurrentProcess(), out copy, 0, true, DUPLICATE_SAME_ACCESS)) return copy;
        SecurityAttributes sa = new SecurityAttributes(); sa.length = (uint)Marshal.SizeOf(typeof(SecurityAttributes)); sa.inherit = true;
        return CreateFile("NUL", access, 3, ref sa, 3, 0, IntPtr.Zero);
    }

    static string RealPython() {
        string self = Path.GetFullPath(Assembly.GetExecutingAssembly().Location);
        foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) {
            try {
                string dir = entry.Trim().Trim('"');
                if (dir.Length == 0 || !Path.IsPathRooted(dir)) continue;
                string file = Path.GetFullPath(Path.Combine(dir, "python.exe"));
                if (String.Equals(file, self, StringComparison.OrdinalIgnoreCase) || !File.Exists(file)) continue;
                if (file.IndexOf("\\WindowsApps\\", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                if (FileVersionInfo.GetVersionInfo(file).ProductName == "Xidian Replay Hub Python bridge") continue;
                return file;
            } catch { /* Invalid/inaccessible PATH entry: try next. */ }
        }
        throw new InvalidOperationException("No installed Python interpreter was found on PATH. Install Python and add it to PATH.");
    }

    // Windows CreateProcess quoting: retain spaces, empty arguments, quotes and trailing backslashes.
    static string Quote(string value) {
        StringBuilder q = new StringBuilder("\""); int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { q.Append('\\', 2 * slashes + 1); q.Append('"'); }
            else { q.Append('\\', slashes); q.Append(c); }
            slashes = 0;
        }
        q.Append('\\', 2 * slashes); q.Append('"'); return q.ToString();
    }

    static int Main(string[] args) {
        StartupInfo si = new StartupInfo(); ProcessInfo pi = new ProcessInfo(); IntPtr job = IntPtr.Zero;
        try {
            string python = RealPython();
            StringBuilder command = new StringBuilder(Quote(python));
            foreach (string arg in args) command.Append(' ').Append(Quote(arg));
            si.cb = (uint)Marshal.SizeOf(typeof(StartupInfo)); si.dwFlags = STARTF_USESTDHANDLES;
            si.hStdInput = Std(-10, 0x80000000); si.hStdOutput = Std(-11, 0x40000000); si.hStdError = Std(-12, 0x40000000);
            if (!Valid(si.hStdInput) || !Valid(si.hStdOutput) || !Valid(si.hStdError)) throw new InvalidOperationException("Cannot set up Python standard streams.");
            if (!CreateProcess(python, command, IntPtr.Zero, IntPtr.Zero, true, CREATE_NO_WINDOW | CREATE_SUSPENDED, IntPtr.Zero, null, ref si, out pi))
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            // If the app cancels by killing this launcher, terminate its Python process tree as well.
            job = CreateJobObject(IntPtr.Zero, null);
            if (Valid(job)) {
                ExtendedLimit limit = new ExtendedLimit(); limit.basic.limitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if (!SetInformationJobObject(job, 9, ref limit, (uint)Marshal.SizeOf(typeof(ExtendedLimit))) || !AssignProcessToJobObject(job, pi.process)) {
                    Close(job); job = IntPtr.Zero;
                }
            }
            if (ResumeThread(pi.thread) == UInt32.MaxValue) { TerminateProcess(pi.process, 1); throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); }
            if (WaitForSingleObject(pi.process, UInt32.MaxValue) != 0) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            uint exit; if (!GetExitCodeProcess(pi.process, out exit)) return 1;
            return unchecked((int)exit);
        } catch (Exception error) {
            try { Console.Error.WriteLine("Replay Hub: " + error.Message); } catch { }
            return 1;
        } finally {
            Close(job); Close(pi.thread); Close(pi.process);
            Close(si.hStdInput); Close(si.hStdOutput); Close(si.hStdError);
        }
    }
}
