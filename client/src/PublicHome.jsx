import { Link } from 'react-router-dom';
import { ArrowRight, Boxes, ClipboardList, ShoppingBag, TriangleAlert, Users } from 'lucide-react';
import { Brand, StockIllustration } from './WorkspaceUI.jsx';

export default function PublicHome({auth}) {
  const workspace = auth ? '/inventory' : '/signup';
  return <main className="public-home">
    <header className="public-nav"><Link to="/" className="brand-link"><Brand/></Link><nav><a href="#how-it-works">How it works</a><a href="#roles">For your team</a><Link className="secondary" to={auth ? '/inventory' : '/login'}>{auth ? 'Open workspace' : 'Staff sign in'}</Link></nav></header>
    <section className="public-hero"><div><span className="hero-eyebrow"><i/> RESTAURANT INVENTORY WORKSPACE</span><h1>Know what’s in your kitchen.</h1><p>MyStock gives restaurant teams one clear place to oversee ingredients, follow up on supplies, and keep every shift informed.</p>
      <div className="public-actions"><Link className="primary" to={workspace}>{auth ? 'Open workspace' : 'Create your team'} <ArrowRight size={16}/></Link><Link className="secondary" to={auth ? '/inventory' : '/login'}>{auth ? 'View inventory' : 'Staff sign in'}</Link></div></div>
      <StockIllustration className="public-illustration"/>
    </section>
    <section className="public-features" id="how-it-works"><span className="hero-eyebrow"><i/> HOW IT WORKS</span><h2>One workspace for your stockroom</h2>
      <div className="public-cards">{[[Boxes,'Track inventory','Add ingredients and supplies, record deliveries, and view current quantities.'],[TriangleAlert,'Spot low stock','See which items need attention before the next service.'],[ClipboardList,'Plan restocking','Review stock and prepare orders on the restaurant schedule.']].map(([Icon,title,copy],i)=><article key={title}><span className={'metric-icon '+['purple','orange','teal'][i]}><Icon size={19}/></span><h3>{title}</h3><p>{copy}</p></article>)}</div>
    </section>
    <section className="public-roles" id="roles"><div><span className="hero-eyebrow"><i/> FOR YOUR TEAM</span><h2>Clear roles for every shift</h2><p>Supervisors manage stock and invite staff. Chefs record kitchen use, and hosts can check availability.</p></div><span className="metric-icon purple"><Users size={24}/></span></section>
    <section className="public-roles"><div><span className="hero-eyebrow"><i/> ONLINE ORDERS</span><h2>Connect your restaurant website</h2><p>MyStock supports Shopify order tracking for linked inventory items.</p></div><span className="metric-icon teal"><ShoppingBag size={24}/></span></section>
    <footer className="public-footer"><Brand/><span>Restaurant inventory · Developed by Henry</span></footer>
  </main>;
}
