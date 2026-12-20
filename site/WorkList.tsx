import React from 'react'
import { fetchListIfChanged, startSilentPoll } from './silentRefresh'
import ResultWork from './ResultWork'

class WorkList extends React.Component<any, any> {
  state: any = {}
  _stopSilentPoll: (() => void) | null = null

  async componentDidMount() {
    const response = await this.props.getListOfWorks()
    this.setState({
      works: response.data.data
    })
    this._stopSilentPoll = startSilentPoll(async () => {
      const fresh = await fetchListIfChanged(
        this.state.works,
        () => this.props.getListOfWorks()
      )
      if (fresh) this.setState({ works: fresh })
    })
  }

  componentWillUnmount() {
    this._stopSilentPoll?.()
  }

  render() {
    const works = this.state.works
    const display = works === undefined
      ? null
      : this.props.limit ? works.slice(0, this.props.limit) : works
    return (
      <div className="work-list">
        {works === undefined ? null : works.length === 0 ? (
          this.props.hideWhenEmpty ? null : (
            <div className="search-empty-state">No works found.</div>
          )
        ) : display.map((work: any) => (
          <ResultWork work={work} key={'work-list-' + work._id} hidePileId={this.props.hidePileId} />
        ))}
      </div>
    )
  }
}

export default WorkList
