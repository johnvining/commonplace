import React from 'react'
import { fetchListIfChanged, startSilentPoll } from './silentRefresh'
import { Link } from 'react-router'
import idea_img from 'url:./icons/idea.svg'
import note_img from 'url:./icons/write.svg'
import PinButton from './PinButton'

class IdeaList extends React.Component<any, any> {
  state: any = {}
  _stopSilentPoll: (() => void) | null = null

  async componentDidMount() {
    const response = await this.props.getListOfIdeas()
    this.setState({
      ideas: response.data.data,
    })
    this._stopSilentPoll = startSilentPoll(async () => {
      const fresh = await fetchListIfChanged(
        this.state.ideas,
        () => this.props.getListOfIdeas()
      )
      if (fresh) this.setState({ ideas: fresh })
    })
  }

  componentWillUnmount() {
    this._stopSilentPoll?.()
  }

  render() {
    return (
      <div className="idea-list">
        {this.state.ideas === undefined ? null : this.state.ideas.length === 0 ? (
          <div className="search-empty-state">No ideas found.</div>
        ) : (
          <div>
            {(this.props.limit ? this.state.ideas.slice(0, this.props.limit) : this.state.ideas).map((idea: any) => {
              return (
                <div className="result-box" key={'idea-list-' + idea._id}>
                    <div className="result-box header">
                      <Link to={`/idea/${idea._id}`} className="result-row-main">
                        <img src={idea_img} />
                        {idea.name}
                      </Link>
                      <PinButton
                        type="idea"
                        id={idea._id}
                        label={idea.name}
                        href={`/idea/${idea._id}`}
                        compact={true}
                        className="pin-button-inline"
                      />
                    </div>
                    {idea.note_count ? (
                      <Link to={`/idea/${idea._id}`} tabIndex={-1} className="result-box content">
                        <img src={note_img} />
                        {idea.note_count}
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

export default IdeaList
