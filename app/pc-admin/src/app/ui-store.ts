import {create} from 'zustand';
interface UiState {sidebarCollapsed:boolean;sidebarUserChoice:boolean;syncSidebarViewport:(compact:boolean)=>void;settingsOpen:boolean;openSettings:()=>void;closeSettings:()=>void;sessionError:401|403|null;sessionClosedNotice:string|null;loginAfterLogout:boolean;finishLogout:(notice:string)=>void;toggleSidebar:()=>void;failSession:(status:401|403)=>void;closeSession:(notice:string)=>void;reset:()=>void}
const compactViewport=()=>typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia('(max-width: 1280px)').matches;
const initialSidebar=()=>({sidebarCollapsed:compactViewport(),sidebarUserChoice:false});
// UI state only. Auth, cards, statuses and future command results belong to the API/Query.
export const useUiStore=create<UiState>()(set=>({...initialSidebar(),settingsOpen:false,sessionError:null,sessionClosedNotice:null,loginAfterLogout:false,
  openSettings:()=>set({settingsOpen:true}),closeSettings:()=>set({settingsOpen:false}),
  toggleSidebar:()=>set(s=>({sidebarCollapsed:!s.sidebarCollapsed,sidebarUserChoice:true})),
  syncSidebarViewport:compact=>set(s=>s.sidebarUserChoice||s.sidebarCollapsed===compact?s:{sidebarCollapsed:compact}),
  // A presentation fence raised only by a real HTTP authorization failure.
  failSession:status=>set({...initialSidebar(),settingsOpen:false,sessionError:status,sessionClosedNotice:null,loginAfterLogout:false}),
  closeSession:notice=>set({...initialSidebar(),settingsOpen:false,sessionError:null,sessionClosedNotice:notice,loginAfterLogout:false}),
  finishLogout:notice=>set({...initialSidebar(),settingsOpen:false,sessionError:null,sessionClosedNotice:notice,loginAfterLogout:true}),
  reset:()=>set({...initialSidebar(),settingsOpen:false,sessionError:null,sessionClosedNotice:null,loginAfterLogout:false})}));
