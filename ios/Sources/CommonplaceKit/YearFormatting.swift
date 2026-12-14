import Foundation

// MARK: - Year display (site/utils.ts formatYear/yearsLabel)
//
// The one owner for picker-year subtitles (plan §2.4/U3) and, from
// U6, citation years. Years before 1 show as BC; the stored value
// stays numeric. Returns nil (web: "") when there are no years, so
// callers can bind the result straight to an optional subtitle.

/// `-384` → `"384 BC"`, `2020` → `"2020"` (web `formatYear`).
public func formatYear(_ year: Int) -> String {
    year < 0 ? "\(-year) BC" : String(year)
}

/// Author years: `"1924–2020"`, `"b. 1962"`, `"d. 1980"`.
public func yearsLabel(birthYear: Int?, deathYear: Int?) -> String? {
    switch (birthYear, deathYear) {
    case let (birth?, death?):
        return "\(formatYear(birth))\u{2013}\(formatYear(death))"
    case let (birth?, nil):
        return "b. \(formatYear(birth))"
    case let (nil, death?):
        return "d. \(formatYear(death))"
    case (nil, nil):
        return nil
    }
}

/// Idea/pile years: `"1947–1991"`, `"1947–"`, `"–1991"`, or `"1783"`
/// when both years are the same.
public func yearsLabel(startYear: Int?, endYear: Int?) -> String? {
    if startYear == nil && endYear == nil { return nil }
    if startYear == endYear, let startYear { return formatYear(startYear) }
    return "\(startYear.map(formatYear) ?? "")\u{2013}\(endYear.map(formatYear) ?? "")"
}

public func yearsLabel(_ author: Author) -> String? {
    yearsLabel(birthYear: author.birth_year, deathYear: author.death_year)
}

/// Age in a given calendar year — an author's age at a work's
/// publication (#444, web `ageAtYear`). Negative stored years
/// are BC labels, so a span crossing into AD does not count an
/// invented year zero. A work dated after a known death year,
/// before the birth year, or with either year missing gets nil.
public func ageAtYear(birthYear: Int?, year: Int?, deathYear: Int? = nil) -> Int? {
    guard let birthYear, let year else { return nil }
    if let deathYear, year > deathYear { return nil }
    let age = year - birthYear - (birthYear < 0 && year > 0 ? 1 : 0)
    return age >= 0 ? age : nil
}

public func yearsLabel(_ idea: Idea) -> String? {
    yearsLabel(startYear: idea.start_year, endYear: idea.end_year)
}

public func yearsLabel(_ pile: Pile) -> String? {
    yearsLabel(startYear: pile.start_year, endYear: pile.end_year)
}
