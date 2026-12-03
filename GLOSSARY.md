# thousands

A Foundry VTT module automating the Strength of Thousands campaign's Magaambya academia, campus relationship, and diplomacy subsystems on top of PF2e character sheets and native rolls.

## Language

### Academia

**Academic Rank**:
A character's standing at the Magaambya (`Initiate`, `Attendant`, `Conversant`, or `Lore-Speaker`), which gates available **Academia Activities** and rank-dependent **Branch Benefits**.
_Avoid_: Tier, grade, title

**Branch**:
One of the five Magaambya schools of study (`Cascade Bearers`, `Emerald Boughs`, `Rain-Scribes`, `Tempest-Sun Mages`, `Uzunjati`), each tied to specific skills, Lore, and feats.
_Avoid_: School, house, track

**Primary Branch**:
A character's main **Branch**, whose **Branch Cap** equals the character's level.
_Avoid_: Main branch, major branch

**Secondary Branch**:
A character's second **Branch**, whose **Branch Cap** equals half the character's level (rounded down).
_Avoid_: Minor branch, off-branch

**Branch Level**:
A character's numeric progress (0–20) in a **Branch**, unlocking one **Branch Benefit** per level gained.
_Avoid_: Branch rank, score, tier

**Branch Cap**:
The maximum **Branch Level** a character can currently reach in a **Primary Branch** or **Secondary Branch**, unless lifted by an uncapped **Practical Research Site**.
_Avoid_: Limit, ceiling, max level

**Branch Benefit**:
The mechanical reward unlocked at a specific **Branch Level** (1–20), such as `Additional Lore`, `Steeped in History`, `Dedicated Attendant`, `Branch Influence`, skill increases, feats, `Make Your Own Luck`, or `Magical Paragon`.
_Avoid_: Perk, feature, bonus

**Branch Star**:
A carryover marker earned when a successful **Academia Activity** would push a **Branch Level** past its **Branch Cap** (below level 20), resolved on the next level-up by raising the **Branch** to its new **Branch Cap**.
_Avoid_: Overflow, credit, banked level

**Orientation Symbol**:
One of the six Book 1 magic symbols (or `No Symbol`) chosen during orientation, granting an innate cantrip or a temporary spell-saving-throw bonus.
_Avoid_: Initiation symbol, orientation token

**Academia Activity**:
A downtime check that advances a **Branch Level**: `Study` (single check), `Cram` (two checks—or three with a matching **Classroom Advantage**—when at least 2 levels below the **Branch Cap**), or `Practical Research` (available to `Conversant` and `Lore-Speaker` **Academic Ranks**).
_Avoid_: Downtime action, study check

**Practical Research Site**:
One of the seven adventure-specific research locations (`Bloodsalt`, `Prison of the Vacant Eye`, `Mzali Necropolis`, `Osibu`, `Red Star Doorway`, `Hall of Reason`, `The Endless Table`) that alter allowed skills, DC, **Branch Cap**, rewards, or critical-failure consequences for `Practical Research`.
_Avoid_: Research location, preset site

**Study Skip**:
A pending penalty from critically failing `Study`, `Cram`, or freeform `Practical Research` that forfeits the next `Study` opportunity without blocking `Practical Research`.
_Avoid_: Cooldown, study penalty

**Downtime Skip**:
A site-specific recovery penalty (such as `Bloodsalt`) that forfeits the next downtime opportunity across `Study`, `Practical Research`, and **Rebuild Kiutu**.
_Avoid_: Study skip, site lockout

**Rebuild Kiutu**:
The Book 3 companion 1-month downtime activity alongside `Bloodsalt` `Practical Research` that earns party-wide **Restoration Points** on a DC 24 Athletics, Crafting, or Society check and shares the 3-month Bloodsalt downtime window.
_Avoid_: Kiutu restoration, village rebuild

**Restoration Points (RP)**:
Party-wide progress earned via **Rebuild Kiutu** across the 3-month `Bloodsalt` downtime window, determining Chapter 2 survivor outcomes, distress-check DCs, and bonus XP.
_Avoid_: Kiutu points, rebuild points

**Cram Fatigue**:
A lingering risk from `Cram` that triggers a daily DC 8 flat check after resting until the character next takes `Study`, applying `Fatigued` on failure unless suppressed by a **Classroom Advantage**.
_Avoid_: Study fatigue, exhaustion

### Campus Relationships

**Spire Dormitory Student**:
One of the nine fellow students living in Spire Dormitory whose standing is tracked per character.
_Avoid_: Classmate, peer, dormitory NPC

**Attitude**:
A character's current standing with a **Spire Dormitory Student** on the five-step PF2e track (`Hostile`, `Unfriendly`, `Indifferent`, `Friendly`, `Helpful`).
_Avoid_: Standing, disposition, relationship level

**Befriended Threshold**:
The minimum **Attitude** (`Helpful` by default, configurable to `Friendly`) required to hold a **Spire Dormitory Student**'s **Classroom Advantage**.
_Avoid_: Friend level, unlock threshold

**Classroom Advantage**:
A bonus active while a character meets the **Befriended Threshold** for a **Spire Dormitory Student**, modifying specific **Academia Activities** and linking that student's unlocked PF2e spell, item, or witch lesson.
_Avoid_: Student bonus, peer perk

### Influence

**Influence Encounter**:
One of the two campaign-specific social encounter suites supported by `/influence`: `Mzali Diplomacy` (Book 4) and `Dignitary Luncheon` (Book 6).
_Avoid_: Diplomacy tracker, social session

**Influence Figure**:
A named NPC or faction within an **Influence Encounter** with its own Discovery/Influence checks (and Contact checks in `Mzali Diplomacy`), thresholds, and **Influence Points (IP)**.
_Avoid_: Target, dignitary, contact

**Influence Points (IP)**:
Party-wide progress accumulated with an **Influence Figure**, unlocking threshold rewards and cross-figure modifiers.
_Avoid_: Favor, score, standing

**Master Track**:
`Nkiruka`'s IP track in `Mzali Diplomacy`, which gates access to other **Influence Figures**, weekly social rounds, `Mzali Necropolis` research, and Walkena's audience, and advances automatically when other **Influence Figures** reach key thresholds.
_Avoid_: Main track, campaign track

**Delegation Bias**:
A degree-of-success shift or reroll applied when one of the six accompanying Magaambya teachers attends a Discovery or Influence check with a specific `Mzali Diplomacy` **Influence Figure**.
_Avoid_: Teacher modifier, faculty bonus

### Worknesh Combat Ruse

**Combat Ruse**:
The Book 4 Chapter 1 once-per-round 1-action encounter activity used during Worknesh's Challenge to conceal combat prowess and earn party-wide **Ruse Points**.
_Avoid_: Exhibition bluff, ruse check

**Ruse Points**:
Party-wide progress accrued from **Combat Ruse** checks and the exhibition match outcome, determining Worknesh's starting decaying `clumsy` and `enfeebled` condition values (`1–4`) in Chapter 3.
_Avoid_: Deception points, exhibition score

### Workflow

**Apply Card**:
A chat card posted after a roll, level-up, rest, or direct GM adjustment that previews the planned change and waits for the GM to click **Apply** before mutating state.
_Avoid_: Confirmation prompt, result card
