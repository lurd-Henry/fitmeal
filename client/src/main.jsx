import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import './style.css';
import './home.css';
import './inventory.css';
import './workspace-theme.css';

class AppErrorBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { console.error('MyStock UI error:', error); }
  render() {
    if (this.state.failed) return <main style={{minHeight:'100vh',display:'grid',placeItems:'center',padding:24,background:'#f8f8f5',fontFamily:'sans-serif',color:'#29372b'}}><section style={{maxWidth:480,textAlign:'center'}}><h1>MyStock hit a snag.</h1><p>Refresh the page to try again. If the problem continues, check the latest Static Site deploy logs.</p><button onClick={()=>window.location.reload()}>Reload MyStock</button></section></main>;
    return this.props.children;
  }
}

createRoot(document.getElementById('root')).render(<React.StrictMode><AppErrorBoundary><BrowserRouter><App /></BrowserRouter></AppErrorBoundary></React.StrictMode>);
