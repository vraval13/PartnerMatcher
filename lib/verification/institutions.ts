/**
 * US-20: institution email-domain requirements.
 *
 * A student's institution comes from `profiles.university` (free text entered
 * during onboarding). Known institutions require one of their own domains
 * (subdomains such as `stern.nyu.edu` are accepted). An institution that is not
 * in the registry falls back to "any academic domain" (.edu, .edu.xx, .ac.xx).
 * Alumni mail subdomains never count as a current-student address.
 *
 * To support another institution, add an entry to INSTITUTIONS below.
 */

export type Institution = {
  name: string;
  aliases: string[];
  domains: string[];
};

export const INSTITUTIONS: Institution[] = [
  {
    name: "New York University",
    aliases: [
      "nyu",
      "nyu tandon",
      "nyu tandon school of engineering",
      "tandon school of engineering",
      "nyu stern",
      "nyu courant",
      "nyu shanghai",
      "nyu abu dhabi",
    ],
    domains: ["nyu.edu"],
  },
  {
    name: "Columbia University",
    aliases: ["columbia", "columbia university in the city of new york"],
    domains: ["columbia.edu"],
  },
  {
    name: "Cornell University",
    aliases: ["cornell", "cornell tech"],
    domains: ["cornell.edu"],
  },
  {
    name: "City University of New York",
    aliases: ["cuny", "baruch college", "hunter college", "city college of new york", "ccny"],
    domains: ["cuny.edu"],
  },
  {
    name: "Stevens Institute of Technology",
    aliases: ["stevens", "stevens tech"],
    domains: ["stevens.edu"],
  },
  {
    name: "Rutgers University",
    aliases: ["rutgers", "rutgers university new brunswick"],
    domains: ["rutgers.edu"],
  },
  {
    name: "New Jersey Institute of Technology",
    aliases: ["njit"],
    domains: ["njit.edu"],
  },
  { name: "Fordham University", aliases: ["fordham"], domains: ["fordham.edu"] },
  { name: "The New School", aliases: ["new school", "parsons"], domains: ["newschool.edu"] },
  {
    name: "Stony Brook University",
    aliases: ["stony brook", "suny stony brook"],
    domains: ["stonybrook.edu"],
  },
  { name: "Princeton University", aliases: ["princeton"], domains: ["princeton.edu"] },
  {
    name: "Massachusetts Institute of Technology",
    aliases: ["mit"],
    domains: ["mit.edu"],
  },
  { name: "Harvard University", aliases: ["harvard"], domains: ["harvard.edu"] },
  { name: "Stanford University", aliases: ["stanford"], domains: ["stanford.edu"] },
  {
    name: "University of California, Berkeley",
    aliases: ["uc berkeley", "berkeley", "university of california berkeley"],
    domains: ["berkeley.edu"],
  },
  {
    name: "University of California, Los Angeles",
    aliases: ["ucla", "university of california los angeles"],
    domains: ["ucla.edu"],
  },
  {
    name: "Carnegie Mellon University",
    aliases: ["carnegie mellon", "cmu"],
    domains: ["cmu.edu"],
  },
  {
    name: "Georgia Institute of Technology",
    aliases: ["georgia tech", "gatech"],
    domains: ["gatech.edu"],
  },
  {
    name: "University of Illinois Urbana-Champaign",
    aliases: ["uiuc", "university of illinois", "university of illinois at urbana champaign"],
    domains: ["illinois.edu"],
  },
  {
    name: "University of Michigan",
    aliases: ["umich", "university of michigan ann arbor"],
    domains: ["umich.edu"],
  },
  {
    name: "The University of Texas at Austin",
    aliases: ["ut austin", "university of texas at austin", "utexas"],
    domains: ["utexas.edu"],
  },
];

const ACADEMIC_DOMAIN = /(?:\.edu|\.edu\.[a-z]{2}|\.ac\.[a-z]{2})$/;
const ALUMNI_LABELS = new Set(["alumni", "alum", "alumnae"]);
// Pragmatic address check: one @, a dotted domain, no spaces or angle brackets.
const EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/;

/** Same normalisation as public.verified_students(): trim, collapse spaces, lowercase. */
export function normalizeInstitution(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Looser key for registry lookups: also ignores punctuation and a leading "the". */
function lookupKey(value: string) {
  return normalizeInstitution(value)
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^the /, "");
}

export function findInstitution(university: string | null | undefined): Institution | null {
  const key = lookupKey(university ?? "");
  if (!key) return null;
  return (
    INSTITUTIONS.find(
      (institution) =>
        lookupKey(institution.name) === key ||
        institution.aliases.some((alias) => lookupKey(alias) === key)
    ) ?? null
  );
}

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1);
}

function matchesDomain(domain: string, allowed: string) {
  return domain === allowed || domain.endsWith(`.${allowed}`);
}

function isAlumniDomain(domain: string, base: string) {
  const prefix = domain === base ? "" : domain.slice(0, -(base.length + 1));
  return prefix.split(".").some((label) => ALUMNI_LABELS.has(label));
}

export type DomainRequirement =
  { kind: "institution"; institution: string; domains: string[] } | { kind: "academic" };

/** What the student will be asked for — shown in the UI before they submit. */
export function domainRequirement(university: string | null | undefined): DomainRequirement {
  const institution = findInstitution(university);
  return institution
    ? { kind: "institution", institution: institution.name, domains: institution.domains }
    : { kind: "academic" };
}

export type EmailCheck =
  | { ok: true; email: string; domain: string; requirement: DomainRequirement }
  | {
      ok: false;
      code: "INVALID_EMAIL" | "UNIVERSITY_REQUIRED" | "EMAIL_DOMAIN_MISMATCH";
      message: string;
    };

/**
 * AC3: decide whether `rawEmail` satisfies the email-domain requirement of the
 * student's institution. Pure and synchronous so it is cheap to unit-test.
 */
export function checkInstitutionEmail(
  rawEmail: unknown,
  university: string | null | undefined
): EmailCheck {
  if (!normalizeInstitution(university))
    return {
      ok: false,
      code: "UNIVERSITY_REQUIRED",
      message: "Add your university to your profile before verifying your student email.",
    };
  const email = normalizeEmail(rawEmail);
  if (!email) return { ok: false, code: "INVALID_EMAIL", message: "Enter a valid email address." };

  const domain = emailDomain(email);
  const requirement = domainRequirement(university);

  if (requirement.kind === "institution") {
    const base = requirement.domains.find((allowed) => matchesDomain(domain, allowed));
    if (!base || isAlumniDomain(domain, base))
      return {
        ok: false,
        code: "EMAIL_DOMAIN_MISMATCH",
        message: `Use your ${requirement.institution} student email (${requirement.domains
          .map((d) => `@${d}`)
          .join(" or ")}).`,
      };
    return { ok: true, email, domain, requirement };
  }

  if (!ACADEMIC_DOMAIN.test(domain) || domain.split(".").some((label) => ALUMNI_LABELS.has(label)))
    return {
      ok: false,
      code: "EMAIL_DOMAIN_MISMATCH",
      message:
        "Use the student email issued by your institution (for example an address ending in .edu or .ac.uk).",
    };
  return { ok: true, email, domain, requirement };
}
