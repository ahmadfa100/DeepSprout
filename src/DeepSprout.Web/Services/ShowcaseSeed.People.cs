namespace DeepSprout.Web.Services;

internal sealed partial class ShowcaseSeeder
{
    private const string Nebras = "Nebras Academy for Technology & Careers";
    private const string Green = "Green Horizons Environmental Society";

    // Joined dates are on the anchor calendar. Individual = the person has a personal (Individual) workspace.
    internal sealed record AccountRow(string Key, string Name, string Email, string Role, string Institution,
        string Placement, DateOnly Joined, bool Individual, string Profile = "");

    internal static readonly AccountRow[] Accounts =
    [
        new("rania", "Rania Al-Tamimi", "rania.tamimi@nebras-academy.test", "Institution Representative", Nebras,
            "All Nebras initiatives (Director of Programs)", new(2026, 1, 6), false),
        new("khaled", "Khaled Al-Momani", "khaled.momani@nebras-academy.test", "Supervisor", Nebras,
            "Initiative A and Initiative B (also both 2026 cohorts)", new(2026, 1, 20), false),
        new("omar", "Omar Al-Khalil", "omar.khalil@nebras-academy.test", "Trainer (Coach)", Nebras,
            "Initiative A — Full-Stack Software Development", new(2026, 1, 20), false),
        new("lina", "Lina Al-Masri", "lina.masri@nebras-academy.test", "Trainer (Coach)", Nebras,
            "Initiative B — Applied Artificial Intelligence", new(2026, 5, 28), false),
        new("samer", "Samer Al-Khasawneh", "samer.khasawneh@greenhorizons.test", "Institution Representative", Green,
            "Green Horizons programs and Outdoor Activities (Executive Director)", new(2026, 2, 10), false),
        new("nadia", "Nadia Al-Zubi", "nadia.zubi@greenhorizons.test", "Supervisor", Green,
            "Environmental Field Leadership initiative and the Dibeen Field Camp", new(2026, 3, 1), false),
        new("ibrahim", "Dr. Ibrahim Al-Sharif", "ibrahim.sharif@greenhorizons.test", "Trainer (Coach)", Green,
            "Environmental Field Leadership Program — field assignments", new(2026, 10, 25), false),

        // Initiative A — Full-Stack Software Development (Omar Al-Khalil)
        new("hamza", "Hamza Al-Khatib", "hamza.khatib@jomail.test", "Student", Nebras, "Initiative A", new(2026, 2, 8), true,
            "Advanced: Web Foundations graduate, spring field camp, 9 months of practice"),
        new("ahmad", "Ahmad Al-Hamdan", "ahmad.hamdan@jomail.test", "Student", Nebras, "Initiative A", new(2026, 10, 4), true,
            "Active: current cohort only, steady weekly work"),
        new("mohammad", "Mohammad Al-Zoubi", "mohammad.zoubi@jomail.test", "Student", Nebras, "Initiative A", new(2026, 2, 9), true),
        new("ali", "Ali Al-Najjar", "ali.najjar@jomail.test", "Student", Nebras, "Initiative A", new(2026, 10, 2), true),
        new("sara", "Sara Al-Hassan", "sara.hassan@jomail.test", "Student", Nebras, "Initiative A", new(2026, 1, 4), true,
            "High-achieving: two completed courses, a field camp, a year of practice, top grades"),
        new("noor", "Noor Al-Shami", "noor.shami@jomail.test", "Student", Nebras, "Initiative A", new(2026, 2, 10), true),
        new("yazan", "Yazan Haddad", "yazan.haddad@jomail.test", "Student", Nebras, "Initiative A", new(2026, 10, 5), true),
        new("dana", "Dana Al-Rawashdeh", "dana.rawashdeh@jomail.test", "Student", Nebras, "Initiative A", new(2026, 2, 7), true),
        new("tariq", "Tariq Obeidat", "tariq.obeidat@jomail.test", "Student", Nebras, "Initiative A", new(2026, 2, 12), true,
            "Inactive: active in spring, now missing work and sessions"),
        new("rawan", "Rawan Al-Fayez", "rawan.fayez@jomail.test", "Student", Nebras, "Initiative A", new(2026, 10, 3), true),

        // Initiative B — Applied Artificial Intelligence (Lina Al-Masri)
        new("laith", "Laith Al-Ajlouni", "laith.ajlouni@jomail.test", "Student", Nebras, "Initiative B", new(2026, 2, 11), true,
            "Advanced: Web Foundations and Data Analytics graduate, spring field camp"),
        new("maya", "Maya Khoury", "maya.khoury@jomail.test", "Student", Nebras, "Initiative B", new(2026, 2, 13), true),
        new("zaid", "Zaid Al-Smadi", "zaid.smadi@jomail.test", "Student", Nebras, "Initiative B", new(2026, 6, 7), true),
        new("hala", "Hala Al-Qudah", "hala.qudah@jomail.test", "Student", Nebras, "Initiative B", new(2026, 6, 8), true),
        new("kareem", "Kareem Nasser", "kareem.nasser@jomail.test", "Student", Nebras, "Initiative B", new(2026, 6, 6), true),
        new("jana", "Jana Al-Bitar", "jana.bitar@jomail.test", "Student", Nebras, "Initiative B", new(2026, 9, 20), true),
        new("faris", "Faris Al-Hiyari", "faris.hiyari@jomail.test", "Student", Nebras, "Initiative B", new(2026, 9, 22), true),
        new("leen", "Leen Abu-Ghazaleh", "leen.abughazaleh@jomail.test", "Student", Nebras, "Initiative B", new(2026, 9, 18), true),
        new("basel", "Basel Al-Omari", "basel.omari@jomail.test", "Student", Nebras, "Initiative B", new(2026, 9, 25), true),
        new("reem", "Reem Al-Saleh", "reem.saleh@jomail.test", "Student", Nebras, "Initiative B", new(2026, 9, 24), true,
            "New: admitted from the waiting list on 11 December; minimal progress so far"),

        // Green Horizons — Environmental Field Leadership + Dibeen Field Camp (Dr. Ibrahim Al-Sharif)
        new("abdullah", "Abdullah Al-Kurdi", "abdullah.kurdi@jomail.test", "Student", Green, "Field Leadership + Dibeen Camp", new(2026, 3, 15), true),
        new("ruba", "Ruba Haddadin", "ruba.haddadin@jomail.test", "Student", Green, "Field Leadership + Dibeen Camp", new(2026, 3, 16), true),
        new("mustafa", "Mustafa Al-Tal", "mustafa.tal@jomail.test", "Student", Green, "Field Leadership + Dibeen Camp", new(2026, 10, 30), true),
        new("aya", "Aya Mansour", "aya.mansour@jomail.test", "Student", Green, "Field Leadership + Dibeen Camp", new(2026, 3, 18), true),
        new("hussein", "Hussein Al-Natsheh", "hussein.natsheh@jomail.test", "Student", Green, "Field Leadership + Dibeen Camp", new(2026, 3, 20), true),
        new("salma", "Salma Al-Jabari", "salma.jabari@jomail.test", "Student", Green, "Field Leadership + Dibeen Camp", new(2026, 11, 1), true),
        new("majd", "Majd Al-Rifai", "majd.rifai@jomail.test", "Student", Green, "Field Leadership (camp booking cancelled)", new(2026, 11, 2), true),
        new("tala", "Tala Barakat", "tala.barakat@jomail.test", "Student", Green, "Field Leadership + Dibeen Camp", new(2026, 3, 22), true),
        new("qais", "Qais Shdeifat", "qais.shdeifat@jomail.test", "Student", Green, "Field Leadership + Dibeen Camp", new(2026, 11, 3), true),
        new("yara", "Yara Al-Dajani", "yara.dajani@jomail.test", "Student", Green, "Field Leadership + Dibeen Camp", new(2026, 11, 4), true),

        // Applicants without a current seat: enrollment requests, waiting lists and seat offers.
        new("yousef", "Yousef Al-Tarawneh", "yousef.tarawneh@jomail.test", "Applicant", Nebras,
            "Withdrew from Initiative B on 10 December", new(2026, 9, 21), true),
        new("mais", "Mais Al-Hourani", "mais.hourani@jomail.test", "Applicant", Nebras,
            "Initiative B waiting list; confirmed Dibeen Camp place", new(2026, 9, 26), true),
        new("anas", "Anas Al-Bakri", "anas.bakri@jomail.test", "Applicant", Nebras,
            "Pending application: UI/UX Design Fundamentals (Spring 2027)", new(2026, 12, 3), true),
        new("ghaida", "Ghaida Al-Shboul", "ghaida.shboul@jomail.test", "Applicant", Nebras,
            "Rejected from Initiative A; pending UI/UX application", new(2026, 10, 1), true),
    ];

    internal static readonly string[] TeamA = ["hamza", "ahmad", "mohammad", "ali", "sara", "noor", "yazan", "dana", "tariq", "rawan"];
    internal static readonly string[] TeamB = ["laith", "maya", "zaid", "hala", "kareem", "jana", "faris", "leen", "basel", "reem"];
    internal static readonly string[] TeamE = ["abdullah", "ruba", "mustafa", "aya", "hussein", "salma", "majd", "tala", "qais", "yara"];

    // How strong a student's work is (drives grades and feedback), and how often they miss or are late to sessions.
    private static readonly Dictionary<string, (double Skill, double Absent, double Late)> Learners = new()
    {
        ["sara"] = (.97, .0, .02), ["hamza"] = (.88, .03, .05), ["laith"] = (.93, .02, .03), ["ahmad"] = (.78, .05, .08),
        ["mohammad"] = (.84, .04, .06), ["ali"] = (.72, .08, .12), ["noor"] = (.76, .06, .08), ["yazan"] = (.8, .07, .1),
        ["dana"] = (.83, .04, .05), ["tariq"] = (.58, .35, .15), ["rawan"] = (.7, .1, .1),
        ["maya"] = (.86, .03, .05), ["zaid"] = (.79, .05, .1), ["hala"] = (.74, .07, .08), ["kareem"] = (.62, .12, .14),
        ["jana"] = (.85, .03, .04), ["faris"] = (.7, .08, .12), ["leen"] = (.8, .04, .06), ["basel"] = (.75, .06, .16),
        ["reem"] = (.72, .0, .05), ["yousef"] = (.68, .1, .1),
        ["abdullah"] = (.87, .02, .04), ["ruba"] = (.84, .03, .05), ["mustafa"] = (.73, .06, .1), ["aya"] = (.86, .03, .03),
        ["hussein"] = (.77, .05, .08), ["salma"] = (.8, .05, .06), ["majd"] = (.66, .12, .1), ["tala"] = (.79, .05, .07),
        ["qais"] = (.6, .1, .12), ["yara"] = (.82, .03, .05),
    };

    // Personal journey: when the student started using DeepSprout, when they stopped (inactive), how reliably they
    // do scheduled practice and routines, how often they add optional practice, and their plan choices.
    private sealed record Journey(DateOnly Start, DateOnly? Stop, double Diligence, double Routine, double OnDemand,
        string Goal, string[] Types, int[] Days, string[] Interests, string Minutes);

    private static readonly Dictionary<string, Journey> Journeys = new()
    {
        ["sara"] = new(new(2026, 1, 5), null, .94, .9, .55, "focus-objective", ["depth", "digital-judgment", "visual-observation", "listening"], [0, 1, 3, 5], ["reading-learning", "walking-sports"], "15"),
        ["hamza"] = new(new(2026, 3, 30), null, .84, .8, .3, "focus-objective", ["depth", "digital-judgment", "visual-observation"], [0, 2, 4], ["walking-sports"], "15"),
        ["laith"] = new(new(2026, 5, 4), null, .86, .78, .35, "intentional-phone", ["digital-judgment", "visual-observation", "listening"], [1, 3, 5], ["hobbies"], "10"),
        ["ahmad"] = new(new(2026, 10, 12), null, .76, .7, .12, "reduce-scrolling", ["visual-observation", "digital-judgment"], [0, 3], ["walking-sports"], "10"),
        ["reem"] = new(new(2026, 12, 14), null, .7, .7, 0, "reduce-scrolling", ["visual-observation", "digital-judgment"], [1, 4], ["drawing-creativity"], "10"),
        ["tariq"] = new(new(2026, 2, 16), new(2026, 10, 28), .62, .55, .05, "reduce-scrolling", ["visual-observation", "digital-judgment"], [0, 3], ["friends-family"], "10"),
        ["mohammad"] = new(new(2026, 8, 3), null, .72, .66, .1, "focus-objective", ["depth", "digital-judgment"], [1, 4], ["reading-learning"], "15"),
        ["ali"] = new(new(2026, 10, 19), null, .55, .5, 0, "reduce-scrolling", ["visual-observation", "digital-judgment"], [0, 3], ["walking-sports"], "10"),
        ["noor"] = new(new(2026, 9, 7), null, .68, .72, .05, "offline-time", ["listening", "visual-observation"], [2, 5], ["drawing-creativity"], "10"),
        ["yazan"] = new(new(2026, 10, 26), null, .6, .55, 0, "intentional-phone", ["digital-judgment", "visual-observation"], [1, 4], ["hobbies"], "5"),
        ["dana"] = new(new(2026, 7, 6), null, .78, .8, .15, "focus-objective", ["depth", "visual-observation"], [0, 2, 4], ["reading-learning"], "15"),
        ["rawan"] = new(new(2026, 11, 9), null, .5, .45, 0, "reduce-scrolling", ["visual-observation", "digital-judgment"], [2, 5], ["friends-family"], "10"),
        ["maya"] = new(new(2026, 6, 15), null, .8, .74, .2, "focus-objective", ["depth", "digital-judgment", "listening"], [0, 2, 4], ["reading-learning"], "15"),
        ["zaid"] = new(new(2026, 9, 14), null, .66, .6, .05, "intentional-phone", ["digital-judgment", "visual-observation"], [1, 4], ["walking-sports"], "10"),
        ["hala"] = new(new(2026, 10, 5), null, .64, .7, .05, "offline-time", ["listening", "visual-observation"], [0, 3], ["drawing-creativity"], "10"),
        ["kareem"] = new(new(2026, 11, 2), null, .45, .4, 0, "reduce-scrolling", ["visual-observation", "digital-judgment"], [2, 5], ["hobbies"], "5"),
        ["jana"] = new(new(2026, 9, 28), null, .8, .76, .15, "focus-objective", ["depth", "digital-judgment"], [0, 3], ["reading-learning"], "15"),
        ["faris"] = new(new(2026, 11, 16), null, .58, .5, 0, "reduce-scrolling", ["visual-observation", "digital-judgment"], [1, 4], ["walking-sports"], "10"),
        ["leen"] = new(new(2026, 10, 12), null, .74, .78, .1, "offline-time", ["listening", "visual-observation"], [0, 2, 4], ["drawing-creativity"], "10"),
        ["basel"] = new(new(2026, 11, 23), null, .6, .55, 0, "intentional-phone", ["digital-judgment", "visual-observation"], [1, 4], ["hobbies"], "10"),
        ["abdullah"] = new(new(2026, 4, 6), null, .78, .85, .15, "offline-time", ["listening", "visual-observation", "depth"], [0, 2, 4], ["walking-sports"], "20"),
        ["ruba"] = new(new(2026, 5, 11), null, .74, .8, .1, "offline-time", ["listening", "visual-observation"], [1, 3, 5], ["walking-sports"], "15"),
        ["aya"] = new(new(2026, 4, 13), null, .76, .82, .12, "focus-objective", ["depth", "visual-observation"], [0, 3], ["reading-learning"], "15"),
        ["hussein"] = new(new(2026, 8, 17), null, .64, .7, .05, "offline-time", ["listening", "visual-observation"], [2, 5], ["walking-sports"], "10"),
        ["tala"] = new(new(2026, 6, 1), null, .7, .74, .05, "reduce-scrolling", ["visual-observation", "digital-judgment"], [0, 3], ["friends-family"], "10"),
        ["mustafa"] = new(new(2026, 11, 9), null, .6, .62, 0, "offline-time", ["listening", "visual-observation"], [1, 4], ["walking-sports"], "10"),
        ["salma"] = new(new(2026, 11, 9), null, .7, .72, 0, "offline-time", ["listening", "visual-observation"], [0, 3], ["drawing-creativity"], "10"),
        ["majd"] = new(new(2026, 11, 16), null, .5, .5, 0, "reduce-scrolling", ["visual-observation", "digital-judgment"], [2, 5], ["hobbies"], "5"),
        ["qais"] = new(new(2026, 11, 16), null, .52, .5, 0, "reduce-scrolling", ["visual-observation", "digital-judgment"], [1, 4], ["walking-sports"], "10"),
        ["yara"] = new(new(2026, 11, 9), null, .72, .76, .05, "offline-time", ["listening", "visual-observation"], [0, 3], ["walking-sports"], "15"),
        ["yousef"] = new(new(2026, 10, 5), new(2026, 12, 9), .55, .5, 0, "intentional-phone", ["digital-judgment", "visual-observation"], [1, 4], ["hobbies"], "10"),
        ["mais"] = new(new(2026, 11, 2), null, .68, .7, .05, "offline-time", ["listening", "visual-observation"], [0, 3], ["walking-sports"], "10"),
        ["anas"] = new(new(2026, 12, 7), null, .7, .65, 0, "focus-objective", ["depth", "digital-judgment"], [1, 4], ["reading-learning"], "10"),
        ["ghaida"] = new(new(2026, 11, 23), null, .62, .6, 0, "reduce-scrolling", ["visual-observation", "digital-judgment"], [0, 3], ["drawing-creativity"], "10"),
    };
}
