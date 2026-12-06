import { describe, expect, it } from "vitest";

import {
  monogramFor,
  validateName,
  nameKey,
  planRegistrationBatch,
  registrationNumber,
  registrationTransition,
  type RegistrationBatchItem,
} from "./competition";
import { parseRegistrationCsv, tokenizeCsv, UNVERIFIED_PHONE_SUFFIX } from "./registration-csv";

describe("planRegistrationBatch — behaves identically to N individual actions", () => {
  const items: RegistrationBatchItem[] = [
    { id: "a", status: "submitted" },
    { id: "b", status: "waitlisted" },
    { id: "c", status: "approved" }, // approve is illegal from approved
    { id: "d", status: "rejected" }, // approve is illegal from rejected
  ];

  it("partitions apply/skip exactly as the single-transition decision would", () => {
    const plan = planRegistrationBatch(items, { type: "approve" });
    // a and b can be approved; c and d cannot.
    expect(plan.apply).toEqual([
      { id: "a", next: "approved" },
      { id: "b", next: "approved" },
    ]);
    expect(plan.skip).toEqual([
      { id: "c", reason: "illegal_transition" },
      { id: "d", reason: "illegal_transition" },
    ]);
    // Equivalence: each item's plan entry matches its individual decision.
    for (const item of items) {
      const single = registrationTransition(item.status, { type: "approve" });
      const inApply = plan.apply.find((x) => x.id === item.id);
      if (single.ok) {
        expect(inApply).toEqual({ id: item.id, next: single.next });
      } else {
        expect(plan.skip.find((x) => x.id === item.id)).toEqual({
          id: item.id,
          reason: single.reason,
        });
      }
    }
  });

  it("carries the reject reason requirement into the batch", () => {
    const bad = planRegistrationBatch([{ id: "a", status: "submitted" }], {
      type: "reject",
      reason: "nonsense" as never,
    });
    expect(bad.skip).toEqual([{ id: "a", reason: "reason_required" }]);
    const good = planRegistrationBatch([{ id: "a", status: "submitted" }], {
      type: "reject",
      reason: "duplicate",
    });
    expect(good.apply).toEqual([{ id: "a", next: "rejected" }]);
  });

  it("an empty selection yields an empty plan", () => {
    expect(planRegistrationBatch([], { type: "approve" })).toEqual({ apply: [], skip: [] });
  });
});

describe("registrationNumber + nameKey", () => {
  it("registration number is deterministic and derived from the id tail", () => {
    expect(registrationNumber("01KXABCDEF0123456789ghjkmn")).toBe("RGHJKMN");
    expect(registrationNumber("01KXABCDEF0123456789ghjkmn")).toBe(
      registrationNumber("01KXABCDEF0123456789ghjkmn"),
    );
  });

  it("nameKey normalizes case and whitespace for duplicate detection", () => {
    expect(nameKey("  Rohit   Sharma ")).toBe("rohit sharma");
    expect(nameKey("ROHIT SHARMA")).toBe(nameKey("rohit sharma"));
    expect(nameKey(null)).toBe("");
  });
});

describe("validateName + monogramFor — bounded, and safe to render", () => {
  it("DA-29: names are bounded at both ends", () => {
    expect(validateName("ab")).toEqual({ ok: false, reason: "too_short" });
    expect(validateName("Warriors")).toEqual({ ok: true, value: "Warriors" });
    expect(validateName("W".repeat(61))).toEqual({ ok: false, reason: "too_long" });
    // Trimmed before measuring, so whitespace cannot smuggle a name past either end.
    expect(validateName("   Warriors   ")).toEqual({ ok: true, value: "Warriors" });
  });

  it("DA-29: the monogram comes from alphanumerics, never from markup", () => {
    // Escaped and harmless, but "<IM" on every chip and board is still wrong.
    expect(monogramFor('<img src=x onerror="x">Zed')).toBe("IMG");
    expect(monogramFor("Warriors")).toBe("WAR");
    // Three GRAPHEMES, not three code units — मुं is one cluster, matra intact.
    expect(monogramFor("मुंबई")).toBe("मुंबई");
  });
});

describe("parseRegistrationCsv — validate before writing, reject partial corruption", () => {
  const HEADER = "name,phone,role,base_price_band";

  it("parses a clean file into normalized rows", () => {
    const csv = `${HEADER}\nRohit Sharma,9876543201,batter,A\nJasprit Bumrah,+91 98765 43211,bowler,`;
    const result = parseRegistrationCsv(csv);
    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([
      {
        line: 2,
        name: "Rohit Sharma",
        phone: "+919876543201",
        role: "batter",
        basePriceBand: "A",
        // DA-28: optional profile columns, absent from this file.
        dateOfBirth: null,
        // 0034 desk + kit columns, likewise absent.
        feeStatus: null,
        feeAmountPaise: null,
        feeReference: null,
        note: null,
        fatherName: null,
        jerseyName: null,
        jerseyNumber: null,
        tshirtSize: null,
        trouserSize: null,
        photoDriveId: null,
        battingStyle: null,
        bowlingStyle: null,
        // The squad columns, absent from this file — and NULL, not false, which
        // is the distinction that stops a re-import clearing marks by omission.
        teamName: null,
        isIcon: null,
        isCaptain: null,
        isRetained: null,
        attributes: {},
      },
      {
        line: 3,
        name: "Jasprit Bumrah",
        phone: "+919876543211",
        role: "bowler",
        basePriceBand: null,
        dateOfBirth: null,
        feeStatus: null,
        feeAmountPaise: null,
        feeReference: null,
        note: null,
        fatherName: null,
        jerseyName: null,
        jerseyNumber: null,
        tshirtSize: null,
        trouserSize: null,
        photoDriveId: null,
        battingStyle: null,
        bowlingStyle: null,
        // The squad columns, absent from this file — and NULL, not false, which
        // is the distinction that stops a re-import clearing marks by omission.
        teamName: null,
        isIcon: null,
        isCaptain: null,
        isRetained: null,
        attributes: {},
      },
    ]);
  });

  it("DA-28: optional profile columns ride along when the file supplies them", () => {
    const csv =
      "name,phone,role,base_price_band,date_of_birth,batting_style,bowling_style\n" +
      "Rohit Sharma,9876543201,batter,A,1995-08-15,right_hand_opener,off_break";
    const [row] = parseRegistrationCsv(csv).rows;
    expect(row).toMatchObject({
      dateOfBirth: "1995-08-15",
      battingStyle: "right_hand_opener",
      bowlingStyle: "off_break",
    });
  });

  it("DA-14: an unknown base price band is a line error, not a silent default", () => {
    const csv = `${HEADER}\nRohit Sharma,9876543201,batter,Z\nOk Player,9876543211,bowler,B`;
    // Without the known bands the parser cannot judge, so it stays permissive.
    expect(parseRegistrationCsv(csv).errors).toEqual([]);
    // Given them, a typo stops being a silent reprice to the default band.
    const checked = parseRegistrationCsv(csv, ["A", "B", "C"]);
    expect(checked.errors).toEqual([
      expect.objectContaining({
        line: 2,
        message: 'unknown base price band "Z" (expected A, B, C)',
        fields: ["base_price_band"],
      }),
    ]);
    // The bad line is dropped and the good one survives — the COMMIT path is
    // what refuses the whole file, so the preview can show both halves.
    expect(checked.rows.map((row) => row.line)).toEqual([3]);
    // Case is not the point of failure.
    expect(
      parseRegistrationCsv(`${HEADER}\nRohit Sharma,9876543201,batter,a`, ["A"]).errors,
    ).toEqual([]);
  });

  it("reports per-row errors and yields NO rows to import when any row is bad", () => {
    const csv = `${HEADER}\nOk Player,9876543201,batter,\nX,not-a-phone,striker,\n`;
    const result = parseRegistrationCsv(csv);
    // Row 3 has a short name, bad phone, and bad role — all reported on one line.
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.line).toBe(3);
    expect(result.errors[0]?.message).toMatch(/name|phone|role/);
    // The valid row 2 still parses; the CALLER refuses to commit while errors exist.
    expect(result.rows.map((r) => r.line)).toEqual([2]);
  });

  it("refuses an exported unverified contact number per row, and says why", () => {
    // The export marks a number the player typed on the registration (web 0129).
    const csv = `${HEADER}\nOk Player,9876543201,batter,\nTyped Player,+919812345670${UNVERIFIED_PHONE_SUFFIX},batter,`;
    const result = parseRegistrationCsv(csv);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.line).toBe(3);
    expect(result.errors[0]?.message).toMatch(
      /typed by the player.*not verified — clear the cell to re-import/,
    );
    // Never read as a number: the row yields nothing to import.
    expect(result.rows.map((r) => r.line)).toEqual([2]);
  });

  it("flags duplicate phones within the file", () => {
    const csv = `${HEADER}\nA One,9876543201,batter,\nA Two,98765 43201,bowler,`;
    const result = parseRegistrationCsv(csv);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.message).toMatch(/duplicate phone/);
  });

  it("refuses a file missing required columns", () => {
    const result = parseRegistrationCsv("phone,role\n9812345670,batter");
    expect(result.rows).toEqual([]);
    expect(result.errors[0]?.message).toMatch(/name/);
  });

  it("imports a name with no phone and no role as a club-only player", () => {
    const result = parseRegistrationCsv("name,phone,role\nRohit Sharma,,\nअरविंद बिश्नोई,,");
    expect(result.errors).toEqual([]);
    expect(result.rows.map((row) => [row.name, row.phone, row.role])).toEqual([
      ["Rohit Sharma", null, ""],
      ["अरविंद बिश्नोई", null, ""],
    ]);
  });

  /*
   * QA-03: "QA Aditya Sharma" with a phone and again without one became two
   * approved players and two lots, and the preview said nothing. Two real
   * players can share a name, so it imports — but the preview names the pair.
   */
  it("names a player who appears twice, once with a phone and once without", () => {
    const result = parseRegistrationCsv(
      "name,phone,role\nAditya Sharma,9876543201,batter\nRohit Verma,,\naditya  sharma,,\nAmit Singh,9876543202,\nAmit Singh,9876543203,",
    );
    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(5);
    expect(result.repeatedNames).toEqual([
      { name: "Aditya Sharma", lines: [2, 4] },
      { name: "Amit Singh", lines: [5, 6] },
    ]);
  });

  it("does not repeat a pair it already refuses", () => {
    const result = parseRegistrationCsv("name,phone,role\nRohit Verma,,\nRohit Verma,,");
    expect(result.errors).toHaveLength(1);
    expect(result.repeatedNames).toEqual([]);
  });

  it("imports a file with no phone column at all", () => {
    const result = parseRegistrationCsv("name\nRohit Sharma");
    expect(result.errors).toEqual([]);
    expect(result.rows[0]?.phone).toBeNull();
  });

  it("still refuses a role it cannot read", () => {
    const result = parseRegistrationCsv("name,phone,role\nRohit Sharma,,wicket-taker");
    expect(result.rows).toEqual([]);
    expect(result.errors[0]?.message).toMatch(/invalid cricket role/);
  });

  /*
   * Without a phone the NAME is how a later file finds this player again, so two
   * phoneless rows with one name are a question for the organizer — not two
   * players nobody could ever tell apart.
   */
  it("refuses two phoneless rows with the same name", () => {
    const result = parseRegistrationCsv("name,phone\nRavi Bishnoi,\nravi  bishnoi,");
    expect(result.rows).toHaveLength(1);
    expect(result.errors[0]?.message).toMatch(/two players named "ravi {2}bishnoi" with no phone/);
    expect(result.errors[0]?.fields).toEqual(["name"]);
  });

  it("allows one name twice when each has its own phone", () => {
    const result = parseRegistrationCsv(
      "name,phone\nRavi Bishnoi,9812345670\nRavi Bishnoi,9823456781",
    );
    expect(result.errors).toEqual([]);
  });

  it("handles quoted fields with commas and doubled quotes", () => {
    const csv = `${HEADER}\n"Sharma, Rohit",9876543201,batter,"band ""A"""`;
    const result = parseRegistrationCsv(csv);
    expect(result.errors).toEqual([]);
    expect(result.rows[0]?.name).toBe("Sharma, Rohit");
    expect(result.rows[0]?.basePriceBand).toBe('band "A"');
  });

  it("treats an empty file as an error, not a silent success", () => {
    expect(parseRegistrationCsv("").errors).toHaveLength(1);
    expect(parseRegistrationCsv("   \n  ").errors[0]?.message).toMatch(/empty|column/i);
  });

  it("tokenizer keeps embedded newlines inside quotes", () => {
    expect(tokenizeCsv('a,"line1\nline2",c')).toEqual([["a", "line1\nline2", "c"]]);
  });
});

describe("CSV import — playing styles are parsed, not silently dropped", () => {
  /*
   * RH-1: `batting_style` and `bowling_style` were the only columns nobody
   * validated. The parser passed them through raw and the commit dropped
   * anything it did not recognise, so an organizer importing eighty players
   * with the spelling the product itself shows them ("Right Hand Opener")
   * stored zero styles and was told the file was clean.
   */
  const header = "name,phone,role,base_price_band,batting_style,bowling_style";

  it("accepts the label a person actually sees on screen", () => {
    const result = parseRegistrationCsv(
      `${header}\nAsha Rao,9876543201,batter,A,Right Hand Opener,Off-Break\n`,
    );
    expect(result.errors).toEqual([]);
    expect(result.rows[0]?.battingStyle).toBe("right_hand_opener");
    expect(result.rows[0]?.bowlingStyle).toBe("off_break");
  });

  it("accepts the canonical token, and any casing or separator between them", () => {
    const result = parseRegistrationCsv(
      `${header}\n` +
        `A One,9876543211,batter,A,right_hand_opener,off_break\n` +
        `B Two,9876543212,bowler,A,RIGHT HAND OPENER,OFF BREAK\n` +
        `C Three,9876543213,bowler,A,Right-Hand-Opener,off-break\n`,
    );
    expect(result.errors).toEqual([]);
    expect(result.rows.map((row) => row.battingStyle)).toEqual([
      "right_hand_opener",
      "right_hand_opener",
      "right_hand_opener",
    ]);
    expect(result.rows.map((row) => row.bowlingStyle)).toEqual([
      "off_break",
      "off_break",
      "off_break",
    ]);
  });

  it("REFUSES a style it cannot place, on the line that carries it", () => {
    const result = parseRegistrationCsv(
      `${header}\nDee Four,9876543214,batter,A,Switch Hitter,Doosra\n`,
    );
    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      {
        line: 2,
        name: "Dee Four",
        fields: ["batting_style", "bowling_style"],
        message: 'unknown batting style "Switch Hitter"; unknown bowling style "Doosra"',
      },
    ]);
  });

  it("leaves the columns null when they are empty, and does not error", () => {
    const result = parseRegistrationCsv(`${header}\nEmpty Ella,9876543215,batter,A,,\n`);
    expect(result.errors).toEqual([]);
    expect(result.rows[0]?.battingStyle).toBeNull();
    expect(result.rows[0]?.bowlingStyle).toBeNull();
  });

  it("does not mistake a bowling style for a batting one, or the reverse", () => {
    const result = parseRegistrationCsv(
      `${header}\nCross Wires,9876543216,batter,A,Off-Break,Right Hand Opener\n`,
    );
    expect(result.rows).toEqual([]);
    expect(result.errors[0]?.message).toContain('unknown batting style "Off-Break"');
    expect(result.errors[0]?.message).toContain('unknown bowling style "Right Hand Opener"');
  });
});

/*
 * PHASE 0 — THE FILE A GOOGLE FORM ACTUALLY PRODUCES.
 *
 * Every case below was a silent failure or a whole-file refusal before the
 * parser was taught this vocabulary. The header is still ours (column mapping
 * is phase 1); what changed is that the VALUES are now read the way a person
 * writes them, and refused out loud when they cannot be placed.
 */
describe("parseRegistrationCsv — values as a person writes them", () => {
  const HEADER = "name,phone,role,date_of_birth";
  // Fixed instant: the suite must not change its mind next year.
  const now = new Date("2026-08-30T00:00:00Z");

  it("accepts the role spellings a form produces, and stores the canonical token", () => {
    const csv = [
      HEADER,
      "Rohit Sharma,9876543201,All Rounder,",
      "Jasprit Bumrah,9876543211,Fast Bowler,",
      "Rishabh Pant,9876543212,Wicket Keeper Batsman,",
      "Shubman Gill,9876543213,Batsman,",
    ].join("\n");
    const result = parseRegistrationCsv(csv, undefined, { now });
    expect(result.errors).toEqual([]);
    expect(result.rows.map((row) => row.role)).toEqual([
      "all_rounder",
      "bowler",
      "wicket_keeper",
      "batter",
    ]);
  });

  it("reads a dd/mm/yyyy birthday into the ISO the store and deriveAge require", () => {
    const csv = `${HEADER}\nRohit Sharma,9876543201,batter,15/03/1998`;
    const result = parseRegistrationCsv(csv, undefined, { now });
    expect(result.errors).toEqual([]);
    expect(result.rows[0]?.dateOfBirth).toBe("1998-03-15");
  });

  it("reads the timestamp shape a Form export writes into a date cell", () => {
    const csv = `${HEADER}\nRohit Sharma,9876543201,batter,15/03/1998 14:32:11`;
    expect(parseRegistrationCsv(csv, undefined, { now }).rows[0]?.dateOfBirth).toBe("1998-03-15");
  });

  it("honours the caller's date order for a genuinely ambiguous value", () => {
    const csv = `${HEADER}\nRohit Sharma,9876543201,batter,03/04/1998`;
    expect(
      parseRegistrationCsv(csv, undefined, { now, dateOrder: "mdy" }).rows[0]?.dateOfBirth,
    ).toBe("1998-03-04");
    expect(
      parseRegistrationCsv(csv, undefined, { now, dateOrder: "dmy" }).rows[0]?.dateOfBirth,
    ).toBe("1998-04-03");
  });

  /*
   * THE REGRESSION THIS EXISTS FOR. Before phase 0 this file parsed clean, the
   * unreadable date was stored verbatim, and the player's age read blank on
   * every screen for the rest of the season.
   */
  it("reports an unreadable birthday instead of storing it", () => {
    const csv = `${HEADER}\nRohit Sharma,9876543201,batter,not a date`;
    const result = parseRegistrationCsv(csv, undefined, { now });
    expect(result.rows).toEqual([]);
    expect(result.errors[0]?.message).toMatch(/date of birth/i);
  });

  it("refuses a two-digit year rather than picking a century", () => {
    const csv = `${HEADER}\nRohit Sharma,9876543201,batter,15/03/98`;
    expect(parseRegistrationCsv(csv, undefined, { now }).errors).toHaveLength(1);
  });

  it("refuses a birthday in the future when given a clock", () => {
    const csv = `${HEADER}\nRohit Sharma,9876543201,batter,15/03/2030`;
    expect(parseRegistrationCsv(csv, undefined, { now }).errors[0]?.message).toMatch(/future/i);
  });

  it("still refuses a role it cannot place, naming the value", () => {
    const csv = `${HEADER}\nRohit Sharma,9876543201,Team Manager,`;
    const result = parseRegistrationCsv(csv, undefined, { now });
    expect(result.rows).toEqual([]);
    expect(result.errors[0]?.message).toMatch(/team manager/i);
  });
});
