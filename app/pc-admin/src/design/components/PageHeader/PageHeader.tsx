import type {HTMLAttributes,ReactNode} from 'react';
import {createContext,useContext} from 'react';
import {createPortal} from 'react-dom';
import './page-header.css';

// The same title and action elements live in the desktop header or inline, never both.
export const PageHeaderSlot=createContext<HTMLElement|null>(null);

type Props=Omit<HTMLAttributes<HTMLElement>,'title'> & {title:ReactNode;icon?:ReactNode;description?:ReactNode;actions?:ReactNode};
export function PageHeader({title,icon,description,actions,className='',...props}:Props){
  const slot=useContext(PageHeaderSlot);
  const pageDescription=description?<p>{description}</p>:null;
  if(slot)return <>
    {createPortal(<div {...props} className={'ds-page-header '+className}>
      <h1>{title}</h1>
      {actions?<div className="ds-page-actions tools">{actions}</div>:null}
    </div>,slot)}
    {pageDescription?<div className="desktop-page-description">{pageDescription}</div>:null}
  </>;
  return <header {...props} className={'page-title ds-page-header '+className}><div className="ds-page-heading"><div className="ds-page-heading-line">{icon?<span className="page-icon">{icon}</span>:null}<h1>{title}</h1></div>{pageDescription}</div>{actions?<div className="ds-page-actions tools">{actions}</div>:null}</header>;
}
