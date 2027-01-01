import React from 'react'
import { fetchListIfChanged, startSilentPoll } from './silentRefresh'
import { Link } from 'react-router'
import author_img from 'url:./icons/author.svg'
import note_img from 'url:./icons/write.svg'
import work_img from 'url:./icons/work.svg'
import PinButton from './PinButton'

class AuthorList extends React.Component<any, any> {
  state: any = {}
  _stopSilentPoll: (() => void) | null = null

  async componentDidMount() {
    const response = await this.props.getListOfAuthors()
    this.setState({
      authors: response.data.data,
    })
    this._stopSilentPoll = startSilentPoll(async () => {
      const fresh = await fetchListIfChanged(
        this.state.authors,
        () => this.props.getListOfAuthors()
      )
      if (fresh) this.setState({ authors: fresh })
    })
  }

  componentWillUnmount() {
    this._stopSilentPoll?.()
  }

  render() {
    return (
      <div className="author-list">
        {this.state.authors === undefined ? null : this.state.authors.length === 0 ? (
          <div className="search-empty-state">No authors found.</div>
        ) : (
          <div>
            {(this.props.limit ? this.state.authors.slice(0, this.props.limit) : this.state.authors).map((author: any) => {
              return (
                <div className="result-box" key={'author-list-' + author._id}>
                    <div className="result-box header">
                      <Link to={`/auth/${author._id}`} className="result-row-main">
                        <img src={author_img} />
                        {author.name}
                      </Link>
                      <PinButton
                        type="auth"
                        id={author._id}
                        label={author.name}
                        href={`/auth/${author._id}`}
                        compact={true}
                        className="pin-button-inline"
                      />
                    </div>

                    {author.synonyms?.length ? (
                      <Link to={`/auth/${author._id}`} tabIndex={-1} className="result-box content">
                        Also: {author.synonyms.join('; ')}
                      </Link>
                    ) : null}
                    {author.note_count || author.note_count ? (
                      <Link to={`/auth/${author._id}`} tabIndex={-1} className="result-box content">
                        {author.note_count ? (
                          <>
                            <img src={note_img} />
                            {author.note_count}
                          </>
                        ) : null}
                        {author.work_count ? (
                          <>
                            <img src={work_img} />
                            {author.work_count}
                          </>
                        ) : null}
                      </Link>
                    ) : null}
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }
}

export default AuthorList
