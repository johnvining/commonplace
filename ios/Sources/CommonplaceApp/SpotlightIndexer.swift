import CoreSpotlight
import CommonplaceKit
import Foundation
import UniformTypeIdentifiers

/// System search over the library's recent records: notes,
/// authors, works, ideas, and piles become Spotlight results on
/// iPhone and Mac, deep-linking back through the same Route
/// paths the web uses. Only recent records are indexed — the
/// app's own search remains the way to reach everything else,
/// and a shared device never exposes more than recent titles
/// and a short excerpt. Cleared on logout.
@MainActor
enum SpotlightIndexer {
    static func refresh(client: APIClient) async -> Bool {
        async let notesFetch = try? client.recentItemsNotes()
        async let authorsFetch = try? client.recentAuthors()
        async let worksFetch = try? client.recentWorks()
        async let ideasFetch = try? client.recentIdeas()
        async let pilesFetch = try? client.recentPilesList()

        var items: [CSSearchableItem] = []
        var landed = false

        if let notes = await notesFetch {
            landed = true
            for note in notes {
                guard let id = note._id else { continue }
                let excerpt = (note.text ?? note.take ?? "")
                    .split(whereSeparator: \.isWhitespace)
                    .joined(separator: " ")
                let title = (note.title?.isEmpty == false)
                    ? note.title!
                    : String(excerpt.prefix(60))
                items.append(item(
                    path: "/note/\(id)",
                    domain: "notes",
                    title: title.isEmpty ? "Untitled Note" : title,
                    description: String(excerpt.prefix(200)),
                    keywords: (note.ideas ?? []).compactMap(\.name)
                        + (note.authors ?? []).compactMap(\.name)
                        + [note.work?.name].compactMap { $0 }
                ))
            }
        }
        if let authors = await authorsFetch {
            landed = true
            for a in authors {
                guard let id = a._id, let name = a.name else { continue }
                items.append(item(path: "/auth/\(id)", domain: "authors",
                                  title: name, description: "Author", keywords: []))
            }
        }
        if let works = await worksFetch {
            landed = true
            for w in works {
                guard let id = w._id, let name = w.name else { continue }
                items.append(item(
                    path: "/work/\(id)", domain: "works",
                    title: name,
                    description: joinAuthorNames(w.authors),
                    keywords: (w.authors ?? []).compactMap(\.name)
                ))
            }
        }
        if let ideas = await ideasFetch {
            landed = true
            for i in ideas {
                guard let id = i._id, let name = i.name else { continue }
                items.append(item(
                    path: "/idea/\(id)", domain: "ideas",
                    title: name,
                    description: i.person == true ? "Person" : "Idea",
                    keywords: []
                ))
            }
        }
        if let piles = await pilesFetch {
            landed = true
            for p in piles {
                guard let id = p._id, let name = p.name else { continue }
                items.append(item(path: "/pile/\(id)", domain: "piles",
                                  title: name, description: "Pile", keywords: []))
            }
        }

        guard landed else { return false }
        do {
            try await CSSearchableIndex.default().indexSearchableItems(items)
            Log.spotlight.debug("indexed \(items.count, privacy: .public) items")
        } catch {
            Log.spotlight.error("indexing failed: \(error.localizedDescription, privacy: .public)")
            return false
        }
        return true
    }

    static func clear() {
        CSSearchableIndex.default().deleteAllSearchableItems { _ in }
    }

    /// The route a tapped Spotlight result opens, if any.
    static func route(forActivityInfo info: [AnyHashable: Any]?) -> Route? {
        guard let identifier = info?[CSSearchableItemActivityIdentifier] as? String
        else { return nil }
        return Route(path: identifier)
    }

    private static func item(
        path: String,
        domain: String,
        title: String,
        description: String,
        keywords: [String]
    ) -> CSSearchableItem {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
        attributes.title = title
        attributes.contentDescription = description
        attributes.keywords = keywords
        return CSSearchableItem(
            uniqueIdentifier: path,
            domainIdentifier: domain,
            attributeSet: attributes
        )
    }
}
