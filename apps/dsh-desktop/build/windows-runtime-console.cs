using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;

// A console-subsystem parent supplies the hidden console used by Windows Job
// children. Inherit the original pipes and keep the process tree intact until exit.
internal static class RuntimeConsole
{
    private static int Main(string[] args)
    {
        if (args.Length != 3 || args[0].Length != 48 ||
            Array.Exists(args[0].ToCharArray(), c => "0123456789abcdef".IndexOf(c) < 0) ||
            args[1] != Path.GetFileName(args[1]) || !args[1].EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ||
            Environment.GetEnvironmentVariable("ELECTRON_RUN_AS_NODE") != "1")
            return 2;

        string executable = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", args[1]);
        var start = new ProcessStartInfo(Path.GetFullPath(executable), args[2]) {
            UseShellExecute = false,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        try {
            using (Process runtime = Process.Start(start)) {
                Console.WriteLine("dsh desktop runtime pid " + args[0] + ": " + runtime.Id);
                Console.Out.Flush();
                runtime.WaitForExit();
                return runtime.ExitCode;
            }
        } catch (Win32Exception error) {
            Console.Error.WriteLine("Runtime start failed (Win32 " + error.NativeErrorCode + ")");
            return 1;
        }
    }
}
