import { rx } from "./py";

const words = (s: string) => s.split(/\s+/).filter(Boolean);

// Legal defined terms: shipped as the default "never anonymize" list (whole phrase, a leading "the" is ignored)
export const DEFAULT_NEVER: string[] = [
  ...new Set(
    "offer|offer of place|party|parties|disclosing party|receiving party|disclosing parties|receiving parties|confidential information|confidential materials|agreement|this agreement|effective date|services|term|recipient|discloser|purpose|permitted purpose|affiliate|affiliates|representatives|trade secrets|personal data|data subject|governing law|jurisdiction|schedule|annexure|appendix|exhibit|clause|section|recitals|employer|employee|licensor|licensee|buyer|seller|vendor|supplier|contractor|consultant|customer|client|provider|company".split(
      "|",
    ),
  ),
].sort();

export const GENERIC = new Set(
  words(`manager director executive analyst engineer scientist nurse practitioner accountant officer president vice assistant associate
senior junior lead head chief specialist consultant coordinator administrator supervisor developer designer technician clerk secretary
account data software project management human resources operations business administration sales marketing finance accounting
schedule terms conditions agreement master services service report quarterly annual board directors department team company client
provider customer employee patient grace period bill lading
tel telephone phone mobile mob fax email address subject from to cc bcc dear hi hello regards sincerely signed date invoice total due payment issued
of and the or for in at on with a an
offer place letter form application enrolment enrollment acceptance programme program course welcome notice confirmation receipt certificate statement version effective policy contract
kia ora tena koe haere mai kia kaha certificate declaration checklist handbook guide guidelines procedure requirements
support product legal general everyone all it hr information systems delivery facilitate jira kanban scrum confluence devops power bi cbap psm te tiriti waitangi reo maori`),
);

export const SKILLS = new Set(
  words("python sql excel salesforce jira tableau sap photoshop autocad kubernetes javascript java linux windows aws azure git github word powerpoint outlook oracle"),
);

export const SKILL_CTX = rx(String.raw`(skill|proficien|\btools?\b|technolog|software|expertise|competenc|knowledge of|experience (?:with|in)|certified|familiar)`, "i");

export const BIRTH_CTX = rx(String.raw`(date of birth|dob|born|birth)`, "i");

export const PUBLIC_HOST = rx(String.raw`(\.|^)(gov|govt|mil|edu)(\.[a-z]{2})?$|\.(gov|govt|ac|edu)\.[a-z]{2}$|\.(gov|govt|ac|edu)\.[a-z]{2}\.`);
export const PROFILE_HOST = rx(
  String.raw`(linkedin|github|gitlab|bitbucket|twitter|x|facebook|instagram|medium|behance|dribbble|stackoverflow|kaggle|youtube|tiktok|t|wa|telegram|skype|xing|researchgate|orcid|scholar\.google)\.`,
);

export const ORG_WORDS = rx(
  String.raw`\b(Pvt|Pty|Limited|PLC|Corporation|Incorporated|Inc|Ltd|LLC|LLP|GmbH|Corp|Co|Company|Group|Bank|University|College|Institute|Logistics|Consulting|Partners|Holdings|Technologies|Systems|Solutions|Foundation|Hospital|Council)\b\.?`,
  "i",
);
export const LEGAL_SUFFIX = rx(
  String.raw`\b(Pte\.?\s+Ltd|Sdn\.?\s+Bhd|SpA|SAS|AG|Oy|Pvt\.?\s+Ltd|Pty\.?\s+Ltd|Private Limited|Pty Limited|Ltd|LLC|LLP|Inc|Corp|GmbH|PLC|Limited|Incorporated|Corporation)\b\.?`,
  "i",
);
export const NOT_ORG = rx(
  String.raw`\b(Manager|Analyst|Engineer|Engineering|Director|Officer|Developer|Specialist|Consultant|Assistant|Intern|Science|Studies|Experience|Education|Summary|Skills|References)\b`,
  "i",
);

export const NAME_STARTERS = new Set(
  words("the this that and or by between among contact signed for with from to of at in on as per attn attention dear witness whereas neither either each any all see call email visit"),
);

export const HONOR = rx(String.raw`^(?:Dr|Mr|Mrs|Ms|Miss|Prof|Sir)\.?\s+`, "i");
export const PARTICLES = new Set(words("de del van von der den da di la le du bin al el dos das"));
export const TITLE_LINES = new Set(words("curriculum vitae resume résumé cv profile summary contact contents invoice letter agreement contract"));

/** Words that look like company names but are fine to treat as plain organizations (the "Offer" rule skips them). */
export const COMPANY_WORDS_OK = new Set<string>();

// ---- small Python-like string helpers
export const isUpperChar = (c: string) => c !== c.toLowerCase() && c === c.toUpperCase();
export const isAllUpper = (t: string) => t === t.toUpperCase() && t !== t.toLowerCase();
export const isAlpha = (t: string) => /^\p{L}+$/u.test(t);
