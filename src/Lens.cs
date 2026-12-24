using System;
using System.IO;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using System.Threading;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("Codex Lens")]
[assembly: System.Reflection.AssemblyProduct("Codex Lens")]
[assembly: System.Reflection.AssemblyVersion("0.2.2.0")]
[assembly: System.Reflection.AssemblyFileVersion("0.2.2.0")]
class Lens : Form {
    static readonly string Dir = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string SourceDir=Path.Combine(Dir,"src");
    static string Profile;
    static bool testing;
    static string stage="launch";
    static void TraceStep(string value){if(testing)stage=value;}
    const string Caption="Codex Lens";
    readonly WebView2 web = new WebView2();
    readonly NotifyIcon tray = new NotifyIcon();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    Process backend;
    bool ready, exiting, dragging, anchored = true, shownOnce;
    bool firstDocument=true, minimized=false;
    readonly int ownPid=Process.GetCurrentProcess().Id;
    int mode = 0, oldMode = 0;
    Rectangle[] places = new Rectangle[3];
    Point dragPoint;
    Rectangle dragThreshold;
    bool dragMoved;
    IntPtr lastWindow;
    int lastPid;
    string anchorState;
    DateTime nextSearch;
    delegate bool WindowVisitor(IntPtr window,IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowVisitor visit,IntPtr param);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint command);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attr,out int value,int size);
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr w);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] static extern IntPtr DestroyIcon(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr z,int x,int y,int w,int height,uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h,int a,ref int v,int size);
    static int Dpi(IntPtr h){try{return (int)GetDpiForWindow(h);}catch{return 96;}}
    static Icon Mark(){
        using(var b=new Bitmap(48,48))
        using(var g=Graphics.FromImage(b))
        using(var pen=new Pen(Color.FromArgb(38,29,64),4)){
            g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.FillEllipse(new SolidBrush(Color.FromArgb(178,160,255)),1,1,46,46);
            g.DrawArc(pen,9,9,30,30,34,285);g.DrawArc(pen,16,16,16,16,199,285);
            var h=b.GetHicon();var i=(Icon)Icon.FromHandle(h).Clone();DestroyIcon(h);return i;
        }
    }
    public Lens(){
        Text=Caption;Icon=Mark();BackColor=Color.FromArgb(23,23,27);
        Directory.CreateDirectory(Profile);
        StartPosition=FormStartPosition.Manual;
        var area=Screen.PrimaryScreen.WorkingArea;
        int w=Math.Min(1220,area.Width-32),h=Math.Min(900,area.Height-40);
        places[0]=new Rectangle(area.X+(area.Width-w)/2,area.Y+(area.Height-h)/2,w,h);
        places[1]=new Rectangle(area.Right-580,area.Y+64,540,52);
        places[2]=new Rectangle(area.Right-425,area.Y+100,390,535);
        LoadBounds();Bounds=Fit(places[0]);MinimumSize=new Size(410,420);
        Controls.Add(web);web.Dock=DockStyle.Fill;
        var menu=new ContextMenuStrip();
        menu.Items.Add("打开统计中心",null,(s,e)=>Send("mode:0"));
        menu.Items.Add("状态条",null,(s,e)=>Send("mode:1"));
        menu.Items.Add("监控面板",null,(s,e)=>Send("mode:2"));
        menu.Items.Add("仅托盘",null,(s,e)=>SetMode(3));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("让状态条重新跟随 Codex",null,(s,e)=>{ResumeAnchor();Send("mode:1");});
        menu.Items.Add("显示与刷新设置",null,(s,e)=>Send("preferences"));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出 Codex Lens",null,(s,e)=>CloseApp());
        tray.Text=Caption;tray.Icon=Icon;tray.ContextMenuStrip=menu;
        tray.MouseClick+=(s,e)=>{if(e.Button==MouseButtons.Left){if(!Visible||mode==3)Send("mode:"+oldMode);else SetMode(3);}};
        tray.Visible=!testing;
        timer.Interval=300;timer.Tick+=(s,e)=>Follow();timer.Start();
        Shown+=async (s,e)=>{
            if(shownOnce)return;shownOnce=true;
            TraceStep("shown");
            try{
                var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Profile,testing?"TestWeb":"Web"),new CoreWebView2EnvironmentOptions("--disable-background-networking --disable-sync --disable-component-update --disable-features=msEdgeShoppingAssistant,msEdgeCollections"));
                await web.EnsureCoreWebView2Async(env);
                TraceStep("web");
                var core=web.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled=false;
                core.Settings.AreDevToolsEnabled=false;
                core.Settings.IsStatusBarEnabled=false;
                core.Settings.IsZoomControlEnabled=false;
                core.Settings.AreHostObjectsAllowed=false;
                core.Settings.IsGeneralAutofillEnabled=false;
                core.Settings.IsPasswordAutosaveEnabled=false;
                core.Settings.IsBuiltInErrorPageEnabled=false;
                core.Settings.AreBrowserAcceleratorKeysEnabled=false;
                core.NavigationStarting+=(o,a)=>{
                    if(!firstDocument||(a.Uri!="about:blank"&&!a.Uri.StartsWith("data:text/html")))a.Cancel=true;
                    else firstDocument=false;
                };
                core.NavigationCompleted+=async(o,a)=>{if(testing){string details=await core.ExecuteScriptAsync("document.readyState+' / '+typeof window.chrome.webview+' / '+(document.querySelectorAll('button').length)");if(stage.StartsWith("navigation"))TraceStep("navdone "+a.IsSuccess+" "+details);}};
                core.NewWindowRequested+=(o,a)=>a.Handled=true;
                core.PermissionRequested+=(o,a)=>a.State=CoreWebView2PermissionState.Deny;
                core.DownloadStarting+=(o,a)=>a.Cancel=true;
                core.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
                core.WebResourceRequested+=(o,a)=>{if(!a.Request.Uri.StartsWith("about:"))a.Response=env.CreateWebResourceResponse(null,403,"Blocked","");};
                core.WebMessageReceived+=(o,a)=>{try{HandleMessage(a.TryGetWebMessageAsString());}catch(Exception ex){Problem(ex.Message);}};
                StartService();
                var html=File.ReadAllText(Path.Combine(SourceDir,"lens.html"));
                if(testing)html=html.Replace("const smoke=false","const smoke=true");
                core.NavigateToString(html);
            }catch(Exception ex){Problem(ex.Message);}
        };
        Resize+=(s,e)=>{if(!ready)return;bool next=WindowState==FormWindowState.Minimized;if(next!=minimized){minimized=next;Write(next?"hide":"show");}};
        FormClosing+=(s,e)=>{
            if(!exiting&&!testing&&e.CloseReason==CloseReason.UserClosing){e.Cancel=true;SetMode(3);}
            else Shutdown();
        };
        if(testing){
            var watchdog=new System.Windows.Forms.Timer{Interval=27000};
            watchdog.Tick+=(s,e)=>Problem("测试超时 "+stage);watchdog.Start();
        }
    }
    void Problem(string msg){
        if(exiting)return;
        if(testing){File.WriteAllText(Path.Combine(Profile,"smoke.txt"),"FAILED "+msg);Environment.ExitCode=1;}
        else MessageBox.Show(this,msg,Caption,MessageBoxButtons.OK,MessageBoxIcon.Error);
        CloseApp();
    }
    void StartService(){
        var runtime=Path.Combine(Dir,"runtime","node.exe");
        if(!File.Exists(runtime)||!File.Exists(Path.Combine(SourceDir,"service.cjs")))throw new FileNotFoundException("程序文件不完整。请解压整个 ZIP，保留 runtime 和 src 目录。");
        var si=new ProcessStartInfo(runtime,"--no-warnings \""+Path.Combine(SourceDir,"service.cjs")+"\"");
        si.WorkingDirectory=Dir;si.CreateNoWindow=true;si.UseShellExecute=false;
        si.EnvironmentVariables.Remove("NODE_OPTIONS");si.EnvironmentVariables.Remove("NODE_PATH");
        si.EnvironmentVariables["LENS_SETTINGS_DIR"]=Profile;
        if(testing)si.EnvironmentVariables["CODEX_HOME"]=Environment.GetEnvironmentVariable("CODEX_LENS_TEST_HOME")??Path.Combine(Profile,"empty");
        string cli=testing?"":FindCli();
        si.EnvironmentVariables["LENS_CODEX"]=cli;
        si.RedirectStandardInput=true;si.RedirectStandardOutput=true;si.RedirectStandardError=true;
        si.StandardOutputEncoding=Encoding.UTF8;si.StandardErrorEncoding=Encoding.UTF8;
        backend=new Process{StartInfo=si,EnableRaisingEvents=true};
        backend.OutputDataReceived+=(s,e)=>{
            var data=e.Data;if(exiting||String.IsNullOrEmpty(data)||!IsHandleCreated)return;
            TraceStep("ipc received "+data.Length);
            try{BeginInvoke((Action)(()=>{if(!exiting&&ready&&Visible)web.CoreWebView2.PostWebMessageAsJson(data);}));}catch(InvalidOperationException){}
        };
        backend.Exited+=(s,e)=>{if(!exiting&&IsHandleCreated)try{BeginInvoke((Action)(()=>Problem("数据采集器意外退出，请检查 Node.js 和 Codex 目录。")));}catch(InvalidOperationException){}};
        backend.Start();backend.BeginOutputReadLine();backend.BeginErrorReadLine();
    }
    static string FindCli(){
        foreach(var p in Process.GetProcessesByName("codex")){
            try{string f=p.MainModule.FileName;if(f.IndexOf(@"\WindowsApps\OpenAI.Codex_",StringComparison.OrdinalIgnoreCase)>0&&f.EndsWith(@"\resources\codex.exe",StringComparison.OrdinalIgnoreCase))return f;}catch{}finally{p.Dispose();}
        }
        foreach(var d in (Environment.GetEnvironmentVariable("PATH")??"").Split(';')){
            if(d.IndexOf(@"\WindowsApps\OpenAI.Codex_",StringComparison.OrdinalIgnoreCase)<0)continue;
            var file=Path.Combine(d,"codex.exe");if(File.Exists(file))return file;
        }
        return "";
    }
    void Send(string action){if(ready)web.CoreWebView2.PostWebMessageAsString(action);}
    void Write(string command){try{if(backend!=null&&!backend.HasExited){backend.StandardInput.WriteLine(command);backend.StandardInput.Flush();}}catch{}}
    string userFile {get{return Path.Combine(Profile,"display.json");}}
    void HandleMessage(string msg){
        TraceStep("received "+msg.Substring(0,Math.Min(msg.Length,14)));
        if(msg=="ready"){
            ready=true;
            if(!testing&&File.Exists(userFile)){string prefs=File.ReadAllText(userFile);if(prefs.Length<8000)Send("prefs:"+prefs);}
            Write("ready");return;
        }
        if(testing&&msg.StartsWith("smoke:")){File.WriteAllText(Path.Combine(Profile,"smoke.txt"),msg);if(!msg.StartsWith("smoke:OK"))Environment.ExitCode=1;CloseApp();return;}
        if(msg.StartsWith("mode:")){int n;if(int.TryParse(msg.Substring(5),out n)&&n>=0&&n<=3)SetMode(n);return;}
        if(msg.StartsWith("prefs:")&&msg.Length<8000&&!testing){File.WriteAllText(userFile,msg.Substring(6));return;}
        if(msg.StartsWith("resize:")&&mode>0&&mode<3){
            var parts=msg.Split(':');int x,y;
            if(parts.Length==3&&int.TryParse(parts[1],out x)&&int.TryParse(parts[2],out y)){
                int dpi=Dpi(Handle);var r=Bounds;
                r.Size=new Size(Math.Max(230,Math.Min(860,x))*dpi/96,Math.Max(40,Math.Min(1000,y))*dpi/96+2);
                if(!dragging&&(mode==2||!anchored))r.Location=places[mode].Location;
                if(Bounds!=Fit(r))Bounds=Fit(r);
                Follow();
            }return;
        }
        if(msg.StartsWith("drag:")&&mode>0&&mode<3){
            var coords=msg.Split(':');int x,y;
            if(coords.Length!=3||!int.TryParse(coords[1],out x)||!int.TryParse(coords[2],out y))return;
            dragPoint=new Point(x,y);
            if(!ClientRectangle.Contains(dragPoint))return;
            // The pointer can already have moved when WebView delivers pointerdown.
            var p=PointToScreen(dragPoint);var size=SystemInformation.DragSize;
            dragThreshold=new Rectangle(p.X-size.Width/2,p.Y-size.Height/2,size.Width,size.Height);
            dragging=true;dragMoved=false;timer.Interval=16;Follow();return;
        }
        if(msg=="quit"){CloseApp();return;}
        if(msg=="anchor"){ResumeAnchor();return;}
        if(msg=="local"||msg=="smart"||msg=="refresh"||msg=="history"||msg=="other"||msg=="quota"||msg=="rescan"){
            if(testing&&msg!="other")return;
            Write(msg);
        }
    }
    Rectangle Fit(Rectangle r){
        var a=Screen.FromRectangle(r).WorkingArea;
        r.Width=Math.Min(r.Width,a.Width);r.Height=Math.Min(r.Height,a.Height);
        r.X=Math.Max(a.Left,Math.Min(a.Right-r.Width,r.Left));r.Y=Math.Max(a.Top,Math.Min(a.Bottom-r.Height,r.Top));return r;
    }
    void SetMode(int n){
        if(mode!=n){dragging=false;timer.Interval=300;}
        if(mode!=3&&mode!=n){if(WindowState==FormWindowState.Normal)places[mode]=Bounds;oldMode=mode;}
        if(n==3){mode=3;Hide();Write("hide");return;}
        if(n!=mode){
            mode=n;WindowState=FormWindowState.Normal;MinimumSize=Size.Empty;
            FormBorderStyle=mode==0?FormBorderStyle.Sizable:FormBorderStyle.None;
            TopMost=mode>0;
            Bounds=Fit(places[mode]);
            if(mode==0)MinimumSize=new Size(410,420);
            int val=2;try{DwmSetWindowAttribute(Handle,33,ref val,sizeof(int));}catch{}
        }
        if(!Visible)Show();
        if(WindowState==FormWindowState.Minimized)WindowState=FormWindowState.Normal;
        if(mode==0)Activate();
        Write("show");Follow();
    }
    protected override bool ShowWithoutActivation {get{return mode>0;}}
    void ReportAnchor(string state){
        if(anchorState==state)return;
        anchorState=state;Send("anchorState:"+state);
    }
    void ResumeAnchor(){
        dragging=false;timer.Interval=300;anchored=true;
        anchorState=null;nextSearch=DateTime.MinValue;
        Follow();
    }
    // Accept only visible desktop windows, never a minimized window or a floating tool.
    bool Candidate(IntPtr h,out Rect r){
        r=new Rect();
        if(h==IntPtr.Zero||!IsWindowVisible(h)||IsIconic(h)||GetWindow(h,4)!=IntPtr.Zero||
            !GetWindowRect(h,out r)||r.R-r.L<300||r.B-r.T<200)return false;
        int pid;GetWindowThreadProcessId(h,out pid);
        if(pid==0||pid==ownPid)return false;
        if(h!=lastWindow||pid!=lastPid){
            try{
                using(var p=Process.GetProcessById(pid)){
                    string name=p.ProcessName;
                    if(!name.Equals("ChatGPT",StringComparison.OrdinalIgnoreCase)&&!name.Equals("Codex",StringComparison.OrdinalIgnoreCase))return false;
                }
            }catch{return false;}
        }
        int cloaked;
        if(DwmGetWindowAttribute(h,14,out cloaked,4)==0&&cloaked!=0)return false;
        lastWindow=h;lastPid=pid;return true;
    }
    bool LocateWindow(out Rect r){
        IntPtr front=GetForegroundWindow();
        if(Candidate(front,out r)||Candidate(lastWindow,out r))return true;
        lastWindow=IntPtr.Zero;
        // Lens usually has focus on a button click. Search in desktop Z order.
        if(DateTime.UtcNow<nextSearch)return false;
        nextSearch=DateTime.UtcNow.AddSeconds(1);
        Rect found=new Rect();
        EnumWindows((h,param)=>!Candidate(h,out found),IntPtr.Zero);
        r=found;return lastWindow!=IntPtr.Zero;
    }
    void Follow(){
        if(dragging){
            var p=Cursor.Position;
            if(dragMoved||!dragThreshold.Contains(p)){
                dragMoved=true;
                if(mode==1&&anchored){anchored=false;ReportAnchor("detached");}
                Location=new Point(p.X-dragPoint.X,p.Y-dragPoint.Y);
            }
            if((Control.MouseButtons&MouseButtons.Left)!=0)return;
            timer.Interval=300;dragging=false;
            if(dragMoved&&mode<3){Bounds=Fit(Bounds);places[mode]=Bounds;}
        }
        if(mode!=1||testing||minimized)return;
        if(!anchored){ReportAnchor("detached");return;}
        Rect r;
        if(!LocateWindow(out r)){ReportAnchor("waiting");return;}
        int scale=Dpi(lastWindow);
        var target=Fit(new Rectangle(Math.Max(r.L+5,r.R-Width-156*scale/96),r.T+42*scale/96,Width,Height));
        bool moved=Location==target.Location||SetWindowPos(Handle,IntPtr.Zero,target.X,target.Y,0,0,0x15);
        ReportAnchor(moved?"attached":"failed");
    }
    void LoadBounds(){
        try{
            var lines=File.ReadAllLines(Path.Combine(Profile,"windows.txt"));
            for(int i=0;i<3;i++){var v=Array.ConvertAll(lines[i].Split(','),int.Parse);places[i]=new Rectangle(v[0],v[1],v[2],v[3]);}
            anchored=lines[3]=="1";
        }catch{}
    }
    void Shutdown(){
        timer.Stop();exiting=true;tray.Visible=false;tray.Dispose();
        if(!testing)try{
            if(mode<3&&WindowState==FormWindowState.Normal)places[mode]=Bounds;
            var a=Array.ConvertAll(places,r=>String.Join(",",r.X,r.Y,r.Width,r.Height));
            File.WriteAllText(Path.Combine(Profile,"windows.txt"),String.Join(Environment.NewLine,a)+Environment.NewLine+(anchored?"1":"0"));
        }catch{}
        Write("quit");
        if(backend!=null)try{if(!backend.WaitForExit(1200))backend.Kill();backend.Dispose();}catch{}
        web.Dispose();
    }
    void CloseApp(){exiting=true;Close();}
    [STAThread] static void Main(string[] args){
        testing=Array.IndexOf(args,"--smoke")>=0;
        Profile=testing?Path.Combine(Path.GetTempPath(),"CodexLens-test-"+Process.GetCurrentProcess().Id):
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CodexLensShare");
        if(!testing){
            try{CoreWebView2Environment.GetAvailableBrowserVersionString(null);}
            catch{MessageBox.Show("没有检测到 Microsoft Edge WebView2 运行时。请先检查是否已完整解压，并安装微软 WebView2 Evergreen x64 运行时。",Caption);return;}
        }
        bool first;
        using(var singleton=new Mutex(true,"Local\\CodexLensShare"+(testing?"Test":""),out first)){
            if(!first){if(!testing)MessageBox.Show("Codex Lens 正在运行，请从系统托盘打开。");return;}
            try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}
            Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Lens());
        }
    }
}
