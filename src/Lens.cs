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
    static bool testing,dualTest;
    static string stage="launch";
    static void TraceStep(string value){if(testing)stage=value;}
    const string Caption="Codex Lens";
    const string AppId="CodexLensDesktop";
    const int ShortcutId=17031;
    const string HotkeyLabel="Ctrl+Alt+Shift+L";
    readonly WebView2 web = new WebView2();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    readonly Lens center;
    Lens floating;
    NotifyIcon tray;
    EventWaitHandle wake;
    Process backend;
    System.Threading.Tasks.Task<CoreWebView2Environment> environment;
    bool registered,serviceReady,serviceVisible,serviceQuota,exiting,dualChecking,hasData,quitRequested;
    bool ready,dragging,anchored = true,shownOnce,quotaView,minimized,checkPlacement;
    bool firstDocument=true;
    readonly int ownPid=Process.GetCurrentProcess().Id;
    int mode,layout=2,restoreMode=2;
    Rectangle[] places;
    string afterSync;
    bool IsCenter {get{return this==center;}}
    bool IsUp {get{return Visible&&WindowState!=FormWindowState.Minimized;}}
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window,int id,uint modifiers,uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window,int id);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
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
    // Both forms have their own WebView and native placement. Only the center owns
    // the process lifetime, notification icon, hotkey and single ledger service.
    Lens(Lens root){
        center=root??this;
        places=IsCenter?new Rectangle[3]:center.places;
        Text=IsCenter?Caption:"Codex Lens · 监控面板";Icon=Mark();BackColor=Color.FromArgb(23,23,27);
        StartPosition=FormStartPosition.Manual;
        if(IsCenter){
            Directory.CreateDirectory(Profile);
            var area=Screen.PrimaryScreen.WorkingArea;
            int w=Math.Min(1220,area.Width-32),h=Math.Min(900,area.Height-40);
            places[0]=new Rectangle(area.X+(area.Width-w)/2,area.Y+(area.Height-h)/2,w,h);
            places[1]=new Rectangle(area.Right-580,area.Y+64,540,52);
            places[2]=new Rectangle(area.Right-425,area.Y+100,390,535);
            LoadBounds();MinimumSize=new Size(410,420);
        }else{
            mode=center.restoreMode;
            anchored=center.anchored;
            FormBorderStyle=FormBorderStyle.None;TopMost=true;
        }
        Bounds=Fit(places[mode]);
        Controls.Add(web);web.Dock=DockStyle.Fill;
        Shown+=InitializeWeb;
        Resize+=(s,e)=>{
            bool next=WindowState==FormWindowState.Minimized;
            if(next==minimized)return;
            minimized=next;
            if(ready&&!center.exiting)center.PublishVisibility(!next);
        };
        FormClosing+=(s,e)=>{
            if(!center.exiting&&!center.quitRequested&&e.CloseReason==CloseReason.UserClosing){e.Cancel=true;HideOne();return;}
            if(IsCenter)Shutdown();
        };
    }
    void Start(EventWaitHandle signal){
        wake=signal;
        floating=new Lens(this);
        if(!testing){
            registered=RegisterHotKey(Handle,ShortcutId,0x4007,(uint)Keys.L); // MOD_NOREPEAT | CTRL | ALT | SHIFT
            tray=new NotifyIcon();
            var menu=new ContextMenuStrip();
            menu.Items.Add(registered?"显示 / 隐藏    "+HotkeyLabel:"显示 / 隐藏    "+HotkeyLabel+" 不可用",null,(s,e)=>Toggle());
            menu.Items.Add("打开统计中心",null,(s,e)=>ShowCenter(null));
            menu.Items.Add("状态条",null,(s,e)=>ShowFloat(1,null));
            menu.Items.Add("监控面板",null,(s,e)=>ShowFloat(2,null));
            menu.Items.Add("仅托盘",null,(s,e)=>HideAll());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("让状态条重新跟随 Codex",null,(s,e)=>{floating.ResumeAnchor();ShowFloat(1,null);});
            menu.Items.Add("显示与刷新设置",null,(s,e)=>ShowCenter("preferences"));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出 Codex Lens",null,(s,e)=>CloseApp());
            tray.Text=Caption;tray.Icon=Icon;tray.ContextMenuStrip=menu;
            tray.MouseClick+=(s,e)=>{if(e.Button==MouseButtons.Left)Toggle();};
            tray.Visible=true;
        }else{
            layout=dualTest?3:1;
            var watchdog=new System.Windows.Forms.Timer{Interval=27000};
            watchdog.Tick+=(s,e)=>Problem("测试超时 "+stage);watchdog.Start();
        }
        timer.Interval=250;
        timer.Tick+=(s,e)=>{if(!exiting&&wake.WaitOne(0))Reveal();};
        timer.Start();
        floating.timer.Interval=300;
        floating.timer.Tick+=(s,e)=>floating.Follow();floating.timer.Start();
        Restore();
    }
    void InitializeShortcut(){
        if(!testing&&!center.registered)Send("shortcut:unavailable");
    }
    protected override void WndProc(ref Message m){
        if(m.Msg==0x0312&&m.WParam.ToInt32()==ShortcutId&&IsCenter&&!exiting){Toggle();return;}
        base.WndProc(ref m);
    }
    async void InitializeWeb(object sender,EventArgs args){
        if(shownOnce)return;shownOnce=true;
        TraceStep("shown");
        try{
            if(center.environment==null)
                center.environment=CoreWebView2Environment.CreateAsync(null,Path.Combine(Profile,testing?"TestWeb":"Web"),new CoreWebView2EnvironmentOptions("--disable-background-networking --disable-sync --disable-component-update --disable-features=msEdgeShoppingAssistant,msEdgeCollections"));
            var env=await center.environment;
            if(center.exiting)return;
            await web.EnsureCoreWebView2Async(env);
            if(center.exiting)return;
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
            if(center.backend==null)center.StartService();
            var html=File.ReadAllText(Path.Combine(SourceDir,"lens.html"));
            if(testing&&!dualTest)html=html.Replace("const smoke=false","const smoke=true");
            core.NavigateToString(html);
        }catch(Exception ex){center.Problem(ex.Message);}
    }
    void Problem(string msg){
        if(center.exiting)return;
        if(testing){File.WriteAllText(Path.Combine(Profile,"smoke.txt"),"FAILED "+msg);Environment.ExitCode=1;}
        else MessageBox.Show(this,msg,Caption,MessageBoxButtons.OK,MessageBoxIcon.Error);
        center.CloseApp();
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
            try{BeginInvoke((Action)(()=>{if(!exiting){Receive(data);floating.Receive(data);if(dualTest)VerifyWindows();}}));}catch(InvalidOperationException){}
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
    void Receive(string data){
        if(!ready||!IsUp||center.exiting)return;
        web.CoreWebView2.PostWebMessageAsJson(data);
        // Cross-window navigation may refer to a thread opened while this view
        // was hidden. Wait for a full snapshot rather than a stale lookup.
        if((!hasData||afterSync!=null)&&data.Contains("\"rows\":[")){
            hasData=true;
            if(afterSync!=null){string action=afterSync;afterSync=null;Send(action);}
        }
    }
    void PublishVisibility(bool needRows){
        if(exiting||backend==null||floating==null)return;
        bool left=ready&&IsUp,right=floating.ready&&floating.IsUp;
        bool visible=left||right,quota=(left&&quotaView)||(right&&floating.quotaView);
        if(!serviceReady){
            if(!visible)return;
            serviceReady=true;Write("ready");
        }else if(!visible&&serviceVisible)Write("hide");
        else if(visible&&(!serviceVisible||needRows))Write("show");
        serviceVisible=visible;
        if(serviceQuota!=quota){serviceQuota=quota;Write(quota?"quota":"other");}
    }
    static bool Match(string value,string expression){
        return System.Text.RegularExpressions.Regex.IsMatch(value,@"\A(?:"+expression+@")\z");
    }
    const string Uuid="[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
    void HandleMessage(string msg){
        if(center.exiting||String.IsNullOrEmpty(msg)||msg.Length>8192)return;
        TraceStep("received "+msg.Substring(0,Math.Min(msg.Length,14)));
        if(msg=="ready"){
            ready=true;
            if(!testing||dualTest)Send(IsCenter?"host:center":"host:float");
            if(!testing&&File.Exists(userFile)){string prefs=File.ReadAllText(userFile);if(prefs.Length<8000)Send("prefs:"+prefs);}
            InitializeShortcut();
            if(!IsCenter){Send("mode:"+mode);anchorState=null;Follow();}
            center.PublishVisibility(true);
            return;
        }
        if(testing&&!dualTest&&msg.StartsWith("smoke:")){
            File.WriteAllText(Path.Combine(Profile,"smoke.txt"),msg);
            if(!msg.StartsWith("smoke:OK"))Environment.ExitCode=1;
            center.CloseApp();return;
        }
        if(!ready)return;
        if(Match(msg,"mode:[0-3]")){
            int n=msg[5]-'0';
            if(testing&&!dualTest)return;
            if(n==3)HideOne();
            else if(n==0){if(!IsCenter)center.ShowCenter(null);}
            else if(IsCenter)ShowFloat(n,null);
            else ChangeFloat(n);
            return;
        }
        if(msg=="tray"){if(!testing)center.HideAll();return;}
        if(Match(msg,"center:(?:home|page:[0-7]|preferences(?::[12])?|(?:latest|direct):"+Uuid+")")){
            if(!testing||dualTest)center.ShowCenter(msg.Substring(7));return;
        }
        if(Match(msg,"pin:(?:"+Uuid+")?")){
            if(!testing||dualTest)center.ShowFloat(2,msg);return;
        }
        if(Match(msg,"openThread:"+Uuid)){
            if(!testing){
                try{Process.Start(new ProcessStartInfo("codex://threads/"+msg.Substring(11)){UseShellExecute=true});}
                catch{MessageBox.Show(this,"无法打开该会话，请检查 Codex 的协议关联。",Caption,MessageBoxButtons.OK,MessageBoxIcon.Warning);}
            }
            return;
        }
        if(msg.StartsWith("prefs:")&&msg.Length<8000&&!testing){
            File.WriteAllText(userFile,msg.Substring(6));
            (IsCenter?floating:center).Send(msg);
            return;
        }
        if(msg.StartsWith("resize:")&&mode>0&&mode<3){
            var parts=msg.Split(':');int x,y;
            if(parts.Length==3&&int.TryParse(parts[1],out x)&&int.TryParse(parts[2],out y)){
                int dpi=Dpi(Handle);var r=Bounds;
                r.Size=new Size(Math.Max(230,Math.Min(860,x))*dpi/96,Math.Max(40,Math.Min(1000,y))*dpi/96+2);
                if(!dragging&&(mode==2||!anchored))r.Location=places[mode].Location;
                if(Bounds!=Fit(r))Bounds=Fit(r);
                Follow();
                if(checkPlacement){checkPlacement=false;center.AvoidOverlap();}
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
        if(msg=="quit"){if(!testing)center.CloseApp();return;}
        if(msg=="anchor"){if(!IsCenter)ResumeAnchor();return;}
        if(msg=="quota"||msg=="other"){
            quotaView=msg=="quota";center.PublishVisibility(false);return;
        }
        if(!testing&&(msg=="local"||msg=="smart"||msg=="refresh"||msg=="history"||msg=="rescan"))
            center.Write(msg);
    }
    Rectangle Fit(Rectangle r){
        var a=Screen.FromRectangle(r).WorkingArea;
        r.Width=Math.Min(r.Width,a.Width);r.Height=Math.Min(r.Height,a.Height);
        r.X=Math.Max(a.Left,Math.Min(a.Right-r.Width,r.Left));r.Y=Math.Max(a.Top,Math.Min(a.Bottom-r.Height,r.Top));return r;
    }
    void Remember(){
        if(WindowState==FormWindowState.Normal)places[mode]=Bounds;
        else if(RestoreBounds.Width>0&&RestoreBounds.Height>0)places[mode]=RestoreBounds;
    }
    void HideOne(){
        if(center.exiting)return;
        Remember();
        center.layout=IsCenter&&center.floating.IsUp?2:!IsCenter&&center.IsUp?1:IsCenter?1:2;
        Hide();
        center.PublishVisibility(false);
    }
    void HideAll(){
        int active=(IsUp?1:0)|(floating.IsUp?2:0);
        if(active==0)return;
        layout=active;
        Remember();floating.Remember();
        floating.Hide();Hide();
        PublishVisibility(false);
    }
    void Toggle(){
        if(IsUp||floating.IsUp)HideAll();else Restore();
    }
    void Reveal(){
        if(!IsUp&&!floating.IsUp)Restore();
        if(IsUp)Activate();else if(floating.IsUp)floating.Activate();
    }
    void Restore(){
        int mask=layout;
        if((mask&2)!=0)ShowFloat(floating.mode,null);
        if((mask&1)!=0)ShowCenter(null);
    }
    void MakeVisible(){
        if(!Visible)Show();
        if(WindowState==FormWindowState.Minimized)WindowState=FormWindowState.Normal;
    }
    // Reposition only on explicit window opens or mode changes. Once placed,
    // the monitor can still be dragged over the dashboard without fighting it.
    void AvoidOverlap(){
        if(!IsUp||!floating.IsUp||WindowState!=FormWindowState.Normal)return;
        Rectangle area=Screen.FromRectangle(Bounds).WorkingArea,avoid=floating.Bounds;
        if(!area.IntersectsWith(avoid))return;
        int gap=Math.Max(8,Dpi(Handle)/8);avoid.Inflate(gap,gap);
        Rectangle original=Bounds,best=Rectangle.Empty;
        if(!original.IntersectsWith(avoid))return;
        Rectangle[] zones={
            Rectangle.FromLTRB(area.Left,area.Top,avoid.Left,area.Bottom),
            Rectangle.FromLTRB(avoid.Right,area.Top,area.Right,area.Bottom),
            Rectangle.FromLTRB(area.Left,area.Top,area.Right,avoid.Top),
            Rectangle.FromLTRB(area.Left,avoid.Bottom,area.Right,area.Bottom)
        };
        long largest=0,nearest=long.MaxValue;
        foreach(Rectangle zone in zones){
            int w=Math.Min(zone.Width,original.Width),h=Math.Min(zone.Height,original.Height);
            if(w<MinimumSize.Width||h<MinimumSize.Height)continue;
            int x=Math.Max(zone.Left,Math.Min(original.Left,zone.Right-w));
            int y=Math.Max(zone.Top,Math.Min(original.Top,zone.Bottom-h));
            long dx=x-original.X,dy=y-original.Y,distance=dx*dx+dy*dy,size=(long)w*h;
            if(size>largest||(size==largest&&distance<nearest)){
                largest=size;nearest=distance;best=new Rectangle(x,y,w,h);
            }
        }
        if(!best.IsEmpty)Bounds=best;
    }
    void ShowCenter(string action){
        if(exiting)return;
        bool opening=!IsUp;
        afterSync=action;
        MakeVisible();Activate();
        if(opening)AvoidOverlap();
        if(ready)PublishVisibility(true);
    }
    void ShowFloat(int n,string action){
        if(exiting)return;
        bool opening=!floating.IsUp||floating.mode!=n;
        floating.ChangeFloat(n);floating.afterSync=action;
        floating.MakeVisible();
        if(opening){floating.checkPlacement=true;AvoidOverlap();}
        if(floating.ready){
            floating.Send("mode:"+n);
            PublishVisibility(true);floating.Follow();
        }
    }
    void ChangeFloat(int n){
        if(IsCenter||n==mode)return;
        dragging=false;timer.Interval=300;
        Remember();mode=n;WindowState=FormWindowState.Normal;
        Bounds=Fit(places[mode]);
        checkPlacement=true;
        if(ready)Follow();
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
        if(mode!=1||testing||!ready||!IsUp)return;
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
            for(int i=0;i<3;i++){
                var v=Array.ConvertAll(lines[i].Split(','),int.Parse);
                if(v[2]>0&&v[3]>0)places[i]=new Rectangle(v[0],v[1],v[2],v[3]);
            }
            anchored=lines[3]=="1";
            int mask;
            if(lines.Length>4&&int.TryParse(lines[4],out mask)&&mask>=1&&mask<=3)layout=mask;
            if(lines.Length>5&&lines[5]=="1")restoreMode=1;
        }catch{}
    }
    void Shutdown(){
        if(exiting)return;
        exiting=true;
        if(registered){UnregisterHotKey(Handle,ShortcutId);registered=false;}
        timer.Stop();floating.timer.Stop();
        if(tray!=null){tray.Visible=false;tray.Dispose();}
        if(!testing)try{
            if(Visible)Remember();
            if(floating.Visible)floating.Remember();
            int active=(IsUp?1:0)|(floating.IsUp?2:0);
            if(active!=0)layout=active;
            var a=Array.ConvertAll(places,r=>String.Join(",",r.X,r.Y,r.Width,r.Height));
            int floatMode=floating.mode;
            File.WriteAllLines(Path.Combine(Profile,"windows.txt"),new[]{a[0],a[1],a[2],floating.anchored?"1":"0",layout.ToString(),floatMode.ToString()});
        }catch{}
        Write("quit");
        if(backend!=null)try{if(!backend.WaitForExit(1200))backend.Kill();backend.Dispose();}catch{}
        floating.Dispose();web.Dispose();
    }
    void CloseApp(){if(!exiting){quitRequested=true;Close();}}
    async void VerifyWindows(){
        if(dualChecking)return;
        dualChecking=true;
        try{
            // An isolated profile and disabled mutation IPC let us exercise the
            // actual pair of WebViews, including a switch and a tray round trip.
            for(int i=0;i<120&&!exiting;i++){
                await System.Threading.Tasks.Task.Delay(100);
                if(exiting)return;
                if(!hasData||!floating.hasData)continue;
                if(await web.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('.shell')")!="true")continue;
                if(await floating.web.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('.panel')")!="true")continue;
                int serviceId=backend.Id;
                Close();
                if(!floating.IsUp||IsUp||!serviceVisible)throw new Exception("center close");
                ShowCenter("page:5");
                HideAll();
                if(serviceVisible||floating.Visible||Visible)throw new Exception("hide all");
                Reveal();
                if(!floating.IsUp||!IsUp||!serviceVisible)throw new Exception("restore");
                ShowFloat(1,null);
                await System.Threading.Tasks.Task.Delay(350);
                if(await floating.web.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('.status')")!="true")
                    throw new Exception("strip");
                ShowFloat(2,null);
                await System.Threading.Tasks.Task.Delay(350);
                if(await floating.web.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('.panel')")!="true"||backend.Id!=serviceId||backend.HasExited)throw new Exception("shared service");
                File.WriteAllText(Path.Combine(Profile,"smoke.txt"),"smoke:OK windows=2 services=1 tray=ok center=ok strip=ok panel=ok");CloseApp();return;
            }
            if(!exiting)throw new Exception("dual WebView timeout "+stage);
        }catch(Exception ex){Problem(ex.Message);}
    }
    static void NotifyPrevious(EventWaitHandle signal){
        using(var current=Process.GetCurrentProcess()){
            foreach(var p in Process.GetProcessesByName(current.ProcessName)){
                try{
                    if(p.Id!=current.Id&&String.Equals(p.MainModule.FileName,Application.ExecutablePath,StringComparison.OrdinalIgnoreCase)){
                        AllowSetForegroundWindow(p.Id);break;
                    }
                }catch{}finally{p.Dispose();}
            }
        }
        signal.Set();
    }
    [STAThread] static void Main(string[] args){
        dualTest=Array.IndexOf(args,"--smoke-dual")>=0;
        testing=dualTest||Array.IndexOf(args,"--smoke")>=0;
        Profile=testing?Path.Combine(Path.GetTempPath(),"CodexLens-test-"+Process.GetCurrentProcess().Id):
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),AppId);
        if(!testing){
            try{CoreWebView2Environment.GetAvailableBrowserVersionString(null);}
            catch{MessageBox.Show("没有检测到 Microsoft Edge WebView2 运行时。请先检查是否已完整解压，并安装微软 WebView2 Evergreen x64 运行时。",Caption);return;}
        }
        string key="Local\\"+AppId+(testing?"Test"+Process.GetCurrentProcess().Id:"");
        bool first;
        using(var signal=new EventWaitHandle(false,EventResetMode.AutoReset,key+"Wake"))
        using(var singleton=new Mutex(true,key,out first)){
            if(!first){if(!testing)NotifyPrevious(signal);return;}
            try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}
            Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
            using(var root=new Lens(null))
            using(var context=new ApplicationContext()){
                // Keep a stable hidden receiver for the hotkey and service callbacks.
                // A MainForm on the context would be shown on startup even in panel-only mode.
                root.FormClosed+=(s,e)=>context.ExitThread();
                IntPtr receiver=root.Handle;
                root.BeginInvoke((Action)(()=>root.Start(signal)));
                Application.Run(context);
            }
        }
    }
}
