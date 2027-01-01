import { createNewNoteFromTitle, getAuthStatus, logout } from './Database'
import { createRoot } from 'react-dom/client'
import { clearStoredTheme } from './theme'
import { setPageTitle as setBasePageTitle } from './pageTitle'
import RefreshButton from './RefreshButton'
import PullToRefresh from './PullToRefresh'
import InstantTooltip from './InstantTooltip'
import { Routes, Route, Link, BrowserRouter, useLocation, useNavigate, useParams } from 'react-router'
import plus from 'url:./icons/plus.svg'
import React, { Suspense } from 'react'
import search from 'url:./icons/search.svg'
import home_door from 'url:./icons/home_door.svg'
import * as constants from './constants'
import { KeyboardProvider, useKeyboardScopes, useKeyboardShortcuts, shortcuts } from './KeyboardContext'
import { ToastHost } from './Toast'

class ErrorBoundary extends React.Component<any, any> {
  state: any = { error: null, info: null }
  static getDerivedStateFromError(error: any) { return { error } }
  componentDidCatch(error: any, info: any) {
    console.error('Route error:', error, info)
    this.setState({ info })
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: '32px', fontFamily: 'monospace', maxWidth: '900px' }}>
          <p><strong>Something went wrong.</strong></p>
          <p style={{ fontSize: '12px' }}>{this.state.error?.message}</p>
          <pre style={{ opacity: 0.6, fontSize: '10px', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
            {this.state.error?.stack}
          </pre>
          <pre style={{ opacity: 0.6, fontSize: '10px', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
            {this.state.info?.componentStack}
          </pre>
          <button onClick={() => { this.setState({ error: null, info: null }); window.history.back() }}>
            Go back
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

// Always-visible shell components — kept eager so the chrome renders immediately
import Login from './Login'
import AuthGate from './AuthGate'
import RecentList from './RecentList'
import SearchBar from './SearchBar'
import Sidebar from './Sidebar'
import Stats from './Stats'
import TopBarTimer from './TopBarTimer'
import { TopLevelStandardButton } from './TopLevelStandardButton'
import ViewSelector from './ViewSelector'
import HelpOverlay from './HelpOverlay'

// Route-specific components — lazy-loaded so they don't bloat the initial bundle
const Author      = React.lazy(() => import('./Author'))
const AuthorNotes = React.lazy(() => import('./AuthorNotes'))
const Maintenance = React.lazy(() => import('./Maintenance'))
const Filter = React.lazy(() => import('./Filter'))
const FileList    = React.lazy(() => import('./FileList'))
const FlipList    = React.lazy(() => import('./FlipList'))
const Find        = React.lazy(() => import('./Find'))
const Idea        = React.lazy(() => import('./Idea'))
const Load        = React.lazy(() => import('./Load'))
const NoteView    = React.lazy(() => import('./NoteView'))
const NickView    = React.lazy(() => import('./NickView'))
const Pile        = React.lazy(() => import('./Pile'))
const PileHome    = React.lazy(() => import('./PileHome'))
const RecentItems = React.lazy(() => import('./RecentItems'))
const Work        = React.lazy(() => import('./Work'))
const ScanReview  = React.lazy(() => import('./ScanReview'))
const Read        = React.lazy(() => import('./Read'))
const Time        = React.lazy(() => import('./Time'))
const Timeline    = React.lazy(() => import('./Timeline'))
const Articles    = React.lazy(() => import('./Articles'))
const Article     = React.lazy(() => import('./Article'))
const Pdf         = React.lazy(() => import('./Pdf'))
const Edition     = React.lazy(() => import('./Edition'))
const EditionArchive = React.lazy(() =>
  import('./Edition').then((m) => ({ default: m.EditionArchive }))
)
const EditionReader = React.lazy(() =>
  import('./Edition').then((m) => ({ default: m.EditionReader }))
)
const EditionFeeds = React.lazy(() =>
  import('./Edition').then((m) => ({ default: m.EditionFeeds }))
)
const Writing = React.lazy(() => import('./Writing'))

// Keyed by date so navigating between editions remounts the page:
// the previous edition is never painted while the new one loads (#639).
function EditionRoute({
  setPageTitle,
}: {
  setPageTitle: (t: string) => void
}) {
  const { date } = useParams()
  return <Edition key={date ?? 'today'} setPageTitle={setPageTitle} />
}

class App extends React.Component<any, any> {
  // auth: see AuthGate. Starts 'checking', so the login page doesn't
  // flash up for a signed-in user while the server is asked.
  // barMode: null (closed), 'app' (this app's quick bar,
  // Ctrl+O), or 'apps' (quick app navigation, Ctrl+Shift+O).
  state: any = { barMode: null, viewMode: 1, auth: 'checking', sidebarOpen: false }
  redirectTo: string | null = null
  // Focused element before the quick bar opened, restored on close.
  barReturnFocus: HTMLElement | null = null

  constructor(props: any) {
    super(props)
    this.redirectTo = null
  }

  componentDidMount() {
    const storedViewMode = parseInt(localStorage.viewMode, 10)
    this.setState({
      viewMode: Number.isFinite(storedViewMode)
        ? storedViewMode
        : constants.view_modes.FULL,
    })
    this.validateAuth()
  }

  beforeSearchNavigate() {
    this.setState({ barMode: null })
  }

  openBar(mode: string = 'app') {
    if (!this.state.barMode) {
      this.barReturnFocus = document.activeElement as HTMLElement | null
    }
    this.setState({ barMode: mode })
  }

  closeBar() {
    this.setState({ barMode: null }, () => {
      this.barReturnFocus?.focus?.()
      this.barReturnFocus = null
    })
  }

  // Same chord again closes; the other chord switches mode.
  toggleBar(mode: string = 'app') {
    if (this.state.barMode === mode) this.closeBar()
    else this.openBar(mode)
  }

  setView(view: any) {
    this.setState({ viewMode: view })
    localStorage.viewMode = view
  }

  setPageTitle(title: any) {
    setBasePageTitle(title)
  }

  setNewToken() {
    const redirectTo = this.redirectTo || '/'
    this.redirectTo = null
    this.setState({ auth: 'in' }, () => {
      this.props.navigate(redirectTo)
    })
  }

  validateAuth() {
    this.setState({ auth: 'checking' })
    getAuthStatus()
      .then(() => this.setState({ auth: 'in' }))
      .catch((error: any) => {
        // Only a real auth failure goes to the login page; a network error
        // or server outage keeps the user signed in and offers a retry.
        if (error?.response?.status === 401) {
          this.redirectTo = window.location.pathname + window.location.search
          this.setState({ auth: 'out' })
        } else {
          this.setState({ auth: 'unreachable' })
        }
      })
  }

  async handleLogout() {
    await logout()
    this.setState({ auth: 'out' })
  }

  // New empty note, opened for editing (the + button, or c).
  async createNote() {
    const response = await createNewNoteFromTitle('')
    this.props.navigate('/note/' + response.data._id + '/edit')
  }

  render() {
    if (this.state.auth !== 'in') {
      return (
        <AuthGate
          auth={this.state.auth}
          login={() => <Login onTokenReceived={this.setNewToken.bind(this)} />}
          onRetry={() => this.validateAuth()}
        >
          {null}
        </AuthGate>
      )
    }

    let environment = process.env.NODE_ENV
    // The article reader is distraction-free: no sidebar, no top bar,
    // full width. The PDF reader keeps the Commonplace header and the
    // normal .main max-width column, just no sidebar.
    // Keyboard shortcuts live in AppWithKeyboard and keep working;
    // sidebarOpen is left untouched so other routes restore as-was.
    const articleReader =
      /^\/article\/[^/]+$/.test(this.props.pathname || '') ||
      /^\/edition(\/|$)/.test(this.props.pathname || '') ||
      /^\/writing(\/|$)/.test(this.props.pathname || '')
    const reader =
      articleReader || /^\/pdf\/[^/]+$/.test(this.props.pathname || '')
    return (
      <ErrorBoundary>
      <InstantTooltip />
      <PullToRefresh />
      <div className={'main' + (articleReader ? ' main-reader' : '')}>
        {articleReader ? null : (
        <div className="top-bar">
          <div className="title-bar">
            <Link to="/" className="title-link">
              {environment === 'development' ? (
                <div className="title">DEVELOPMENT </div>
              ) : (
                <div className="title">commonplace </div>
              )}
            </Link>
          </div>
          <div className="stats-center">
            <Stats />
          </div>
          <div className="topbar-timer-center">
            <TopBarTimer />
          </div>
          <div className="top-action-bar">
            <RefreshButton />
            {/* Below 1100px the sidebar has no room beside the page, so it
                opens as a panel from here (#108) */}
            <div className="tool-bar div sidebar-toggle">
              <TopLevelStandardButton
                label="Starred and recent"
                onClick={() => this.setState({ sidebarOpen: !this.state.sidebarOpen })}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                  <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
                </svg>
              </TopLevelStandardButton>
            </div>
            <div className="tool-bar div">
              <TopLevelStandardButton
                label="Search"
                shortcut="/ or Ctrl+O"
                onClick={() => this.openBar()}
              >
                <img src={search} alt="" />
              </TopLevelStandardButton>
            </div>
            <div className="tool-bar div">
              <TopLevelStandardButton
                label="Home"
                shortcut="h"
                href="/"
                onClick={() => this.props.navigate('/')}
              >
                <img src={home_door} alt="" />
              </TopLevelStandardButton>
            </div>
            <div className="tool-bar div">
              <TopLevelStandardButton
                label="New note"
                shortcut="c"
                onClick={() => this.createNote()}
              >
                <img src={plus} alt="" />
              </TopLevelStandardButton>
            </div>
            <div className="tool-bar div">
              <ViewSelector
                viewMode={this.state.viewMode}
                setView={this.setView.bind(this)}
              />
            </div>
          </div>
        </div>
        )}
        {this.state.barMode ? (
          <div
            className="search-overlay"
            onClick={() => this.closeBar()}
          >
            <div
              className="search-overlay-content"
              onClick={(event: any) => event.stopPropagation()}
            >
              <SearchBar
                key={this.state.barMode}
                mode={this.state.barMode}
                beforeNavigate={this.beforeSearchNavigate.bind(this)}
                setView={this.setView.bind(this)}
                onClose={() => this.closeBar()}
                onLogout={this.handleLogout.bind(this)}
              />
            </div>
          </div>
        ) : null}

        <div className={'app-shell' + (reader ? ' app-shell-reader' : '')}>
          {!reader && this.state.sidebarOpen ? (
            <div className="sidebar-backdrop" onClick={() => this.setState({ sidebarOpen: false })} />
          ) : null}
          {reader ? null : (
            <Sidebar open={this.state.sidebarOpen} onClose={() => this.setState({ sidebarOpen: false })} />
          )}
          <div className="app-content">
            <ErrorBoundary>
            <Suspense fallback={null}>
            {/* Keyed by pathname so navigating to another record
                (or edition date) remounts the page instead of
                painting the previous record's header/list under
                the new URL until its fetch lands. Query-only
                changes (Writing piece, Articles save) keep state. */}
            <Routes key={this.props.pathname}>
              <Route
                path="/auth/:id"
                element={
                  <Author
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/auth/:id/notes"
                element={
                  <AuthorNotes
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/file"
                element={
                  <FileList
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/flip"
                element={
                  <FlipList
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/load"
                element={<Load setPageTitle={this.setPageTitle.bind(this)} />}
              />
              <Route
                path="/maintenance"
                element={<Maintenance setPageTitle={this.setPageTitle.bind(this)} />}
              />
              <Route
                path="/filter"
                element={
                  <Filter
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/find/:search"
                element={
                  <Find
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/find/:search/:category"
                element={
                  <Find
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />

              <Route
                path="/idea/:id"
                element={
                  <Idea
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/note/:id"
                element={<NoteView setPageTitle={this.setPageTitle.bind(this)} />}
              />
              <Route
                path="/nick/:nick"
                element={<NickView setPageTitle={this.setPageTitle.bind(this)} />}
              />
              {/* Short nick URLs: /n123456, /w123456, /i123456, /p123456
                  (#308). Static routes like /piles still win. */}
              <Route
                path="/:nick"
                element={
                  <NickView
                    setPageTitle={this.setPageTitle.bind(this)}
                    shortUrl
                  />
                }
              />
              <Route
                path="/note/:id/edit"
                element={
                  <NoteView
                    edit={true}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/pile/:id"
                element={
                  <Pile
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                    showNotes={false}
                  />
                }
              />
              <Route
                path="/pile/:id/notes"
                element={
                  <Pile
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                    showNotes={true}
                  />
                }
              />
              <Route
                path="/piles"
                element={
                  <PileHome
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/"
                element={
                  <RecentList
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/work/:id"
                element={
                  <Work
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/work/:id/scan/:batchId"
                element={
                  <ScanReview />
                }
              />
              <Route
                path="/read/:id"
                element={
                  <Read
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/recent/:type"
                element={
                  <RecentItems
                    viewMode={this.state.viewMode}
                    setPageTitle={this.setPageTitle.bind(this)}
                  />
                }
              />
              <Route
                path="/time"
                element={<Time setPageTitle={this.setPageTitle.bind(this)} />}
              />
              {/* Property URL for the timer surface (Ctrl+Shift+O app navigation) */}
              <Route
                path="/timer"
                element={<Time setPageTitle={this.setPageTitle.bind(this)} />}
              />
              <Route
                path="/timeline"
                element={<Timeline setPageTitle={this.setPageTitle.bind(this)} />}
              />
              <Route
                path="/articles"
                element={<Articles setPageTitle={this.setPageTitle.bind(this)} />}
              />
              <Route
                path="/article/:id"
                element={<Article setPageTitle={this.setPageTitle.bind(this)} />}
              />
              <Route
                path="/edition"
                element={<EditionRoute setPageTitle={this.setPageTitle.bind(this)} />}
              />
              <Route path="/edition/archive" element={<EditionArchive />} />
              <Route path="/edition/feeds" element={<EditionFeeds />} />
              <Route path="/edition/story/:id" element={<EditionReader />} />
              <Route
                path="/edition/:date"
                element={<EditionRoute setPageTitle={this.setPageTitle.bind(this)} />}
              />
              <Route path="/writing" element={<Writing />} />
              <Route path="/writing/pieces" element={<Writing />} />
              <Route
                path="/pdf/:id"
                element={<Pdf setPageTitle={this.setPageTitle.bind(this)} />}
              />
            </Routes>
            </Suspense>
            </ErrorBoundary>
          </div>
        </div>
      </div>
      </ErrorBoundary>
    )
  }
}

// Wrapper component that provides keyboard context and handles global shortcuts
function AppWithKeyboard() {
  const appRef = React.useRef<App | null>(null)
  const [helpOpen, setHelpOpen] = React.useState(false)
  const activeScopes = useKeyboardScopes()
  const navigate = useNavigate()
  const location = useLocation()

  // Global shortcuts (Section 1 in docs)
  useKeyboardShortcuts(
    constants.keyboardScopes.GLOBAL,
    (event: any) => {
      // 1.1 Help Toggle (Ctrl+H) - always available
      if (shortcuts.global.toggleHelp(event)) {
        setHelpOpen((prev: any) => {
          const next = !prev
          console.log('[help-overlay] toggle', { open: next })
          return next
        })
        return true
      }

      // Close help with Escape
      if (helpOpen && event.keyCode === constants.keyCodes.esc) {
        setHelpOpen(false)
        return true
      }

      if (!appRef.current) return false

      const appState = appRef.current.state || {}

      // Close the bar (either mode) with Escape
      if (appState.barMode && event.keyCode === constants.keyCodes.esc) {
        appRef.current.closeBar()
        return true
      }

      // ? also toggles help
      if (shortcuts.global.help(event)) {
        setHelpOpen((prev: any) => !prev)
        return true
      }

      // / opens search
      if (shortcuts.global.search(event)) {
        appRef.current.openBar()
        return true
      }

      // h goes home, c creates a note
      if (shortcuts.global.home(event)) {
        navigate('/')
        return true
      }
      if (shortcuts.global.newNote(event)) {
        appRef.current.createNote()
        return true
      }

      // 1.1 Ctrl+O toggles this app's quick bar; Ctrl+Shift+O
      // toggles quick app navigation (never Cmd+O). While
      // another modal is open neither stacks the bar on top of
      // it; with the bar open, the same chord closes it and the
      // other chord switches mode.
      const barMode = shortcuts.global.toggleSearchBar(event)
        ? 'app'
        : shortcuts.global.toggleAppNav(event)
          ? 'apps'
          : null
      if (barMode) {
        if (
          !appState.barMode &&
          (helpOpen ||
            document.querySelector(
              '[role="dialog"], .help-overlay, .lightbox-backdrop'
            ))
        ) {
          return true
        }
        appRef.current.toggleBar(barMode)
        return true
      }

      // Ctrl+K: quick search (registry search.quick, #457; never Cmd+K)
      if (shortcuts.global.quickSearch(event)) {
        appRef.current.openBar()
        return true
      }

      // 1.2 View Mode Switching
      if (shortcuts.global.viewFull(event)) {
        appRef.current.setView(constants.view_modes.FULL)
        return true
      }
      if (shortcuts.global.viewSlim(event)) {
        appRef.current.setView(constants.view_modes.SLIM)
        return true
      }
      if (shortcuts.global.viewGrid(event)) {
        appRef.current.setView(constants.view_modes.GRID)
        return true
      }
      if (shortcuts.global.viewTile(event)) {
        appRef.current.setView(constants.view_modes.TILE)
        return true
      }

      return false
    },
    [helpOpen]
  )

  // Build current context for help overlay
  const getCurrentContext = () => {
    if (!appRef.current) return {}
    const state = appRef.current.state || {}
    const hasScope = (scope: any) => activeScopes.has(scope)
    const noteMode = hasScope(constants.keyboardScopes.NOTE_EDIT_LINKS)
      ? constants.note_modes.EDIT_LINKS
      : hasScope(constants.keyboardScopes.NOTE_EDIT_IDEAS)
        ? constants.note_modes.EDIT_IDEAS
        : hasScope(constants.keyboardScopes.NOTE_EDIT_PILES)
          ? constants.note_modes.EDIT_PILES
          : hasScope(constants.keyboardScopes.NOTE_EDIT)
            ? constants.note_modes.EDIT
            : hasScope(constants.keyboardScopes.NOTE_SELECTED)
              ? constants.note_modes.SELECTED
              : null
    const entityPage = hasScope(constants.keyboardScopes.ENTITY_PAGE) || hasScope(constants.keyboardScopes.ENTITY_EDIT)
      ? 'Entity'
      : null
    return {
      searchBarOpen: hasScope(constants.keyboardScopes.SEARCH_BAR),
      viewMode: state.viewMode,
      entityPage,
      noteMode,
      activeScopes,
    }
  }

  return (
    <>
      <App ref={appRef} navigate={navigate} pathname={location.pathname} />
      <HelpOverlay
        isVisible={helpOpen}
        onClose={() => setHelpOpen(false)}
        currentContext={getCurrentContext()}
      />
      <ToastHost />
    </>
  )
}

const rootEl = document.getElementById('root')
if (!rootEl) throw new Error('#root not found')
clearStoredTheme()
const root = createRoot(rootEl)
root.render(
  <BrowserRouter>
    <KeyboardProvider>
      <AppWithKeyboard />
    </KeyboardProvider>
  </BrowserRouter>,
)

