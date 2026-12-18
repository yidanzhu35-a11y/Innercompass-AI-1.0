import React, { useState, useEffect } from 'react';
import { UserData, TopicState, AppView, Message } from './types';
import { Dashboard } from './pages/Dashboard';
import { ChatRoom } from './pages/ChatRoom';
import { Report } from './pages/Report';
import { TokenDanceCallback } from './pages/TokenDanceCallback';
import { Button } from './components/Button';
import { APP_DATA } from './data';
import { getCurrentUser, getUserData, updateUserData, logout } from './services/authService';
import { auth as firebaseAuth } from './firebase/config';
import { fetchAuthStatus } from './services/tokenDanceAuth';
import { Login } from './pages/Login';
import { Register } from './pages/Register';

const App: React.FC = () => {
  const [view, setView] = useState<AppView>(AppView.LOGIN);
  const [user, setUser] = useState<UserData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authError, setAuthError] = useState<string | null>(null);
  const [tdAuthorized, setTdAuthorized] = useState<boolean>(false);
  const [tdChecked, setTdChecked] = useState<boolean>(false);

  // Selection State
  const [activeModuleId, setActiveModuleId] = useState<string | null>(null);
  const [activeTopicId, setActiveTopicId] = useState<string | null>(null);

  // OAuth 回调路径：/tokendance/callback
  const isCallbackRoute = window.location.pathname === '/tokendance/callback';

  // 检查 TokenDance 授权状态（仅在已登录时查询）
  const refreshTdAuth = async (uid?: string) => {
    if (!uid && !firebaseAuth.currentUser) return;
    try {
      const status = await fetchAuthStatus();
      setTdAuthorized(status.authorized);
    } catch {
      setTdAuthorized(false);
    } finally {
      setTdChecked(true);
    }
  };

  // Check authentication status on mount
  useEffect(() => {
    const checkAuthStatus = async () => {
      try {
        setIsLoading(true);
        const currentUser = await getCurrentUser();
        if (currentUser) {
          const userData = await getUserData(currentUser.uid);
          setUser(userData);
          setView(AppView.DASHBOARD);
          await refreshTdAuth(currentUser.uid);
        } else {
          setView(AppView.LOGIN);
        }
      } catch (error) {
        console.error('Error checking auth status:', error);
        setView(AppView.LOGIN);
      } finally {
        setIsLoading(false);
      }
    };

    checkAuthStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoginSuccess = async () => {
    try {
      setIsLoading(true);
      setAuthError(null); // Clear any previous errors
      const currentUser = await getCurrentUser();
      if (currentUser) {
        const userData = await getUserData(currentUser.uid);
        setUser(userData);
        setView(AppView.DASHBOARD);
        await refreshTdAuth(currentUser.uid);
      } else {
        setAuthError('无法获取用户信息，请重试');
      }
    } catch (error: any) {
      console.error('Error after login:', error);
      setAuthError(error.message || '登录后处理失败，请重试');
    } finally {
      setIsLoading(false);
    }
  };

  const handleRegisterSuccess = async () => {
    try {
      setIsLoading(true);
      setAuthError(null); // Clear any previous errors
      const currentUser = await getCurrentUser();
      if (currentUser) {
        const userData = await getUserData(currentUser.uid);
        setUser(userData);
        setView(AppView.DASHBOARD);
        await refreshTdAuth(currentUser.uid);
      } else {
        setAuthError('无法获取新注册的用户信息，请重试');
      }
    } catch (error: any) {
      console.error('Error after registration:', error);
      setAuthError(error.message || '注册后处理失败，请重试');
    } finally {
      setIsLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      setIsLoading(true);
      await logout();
      // 清除前端状态；服务端保存的用户 Key 与当前账号绑定，不在此处删除。
      setUser(null);
      setTdAuthorized(false);
      setTdChecked(false);
      setView(AppView.LOGIN);
    } catch (error) {
      console.error('Error logging out:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSelectTopic = (moduleId: string, topicId: string) => {
    setActiveModuleId(moduleId);
    setActiveTopicId(topicId);
    setView(AppView.CHAT);
  };

  const handleSaveProgress = async (
    topicKey: string, 
    messages: Message[], 
    userSummary: string, 
    aiSummary: string, 
    isCompleted: boolean
  ) => {
    if (!user || !user.uid) return;
    
    try {
      const newProgress = { ...user.progress };
      newProgress[topicKey] = {
        isCompleted,
        messages,
        userSummary,
        aiSummary
      };
      
      // Update local state
      setUser({ ...user, progress: newProgress });
      
      // Update in Firestore
      await updateUserData(user.uid, { progress: newProgress });
    } catch (error) {
      console.error('Error saving progress:', error);
    }
  };

  // --- Render Logic ---

  // TokenDance OAuth 回调页（优先于其他视图）
  if (isCallbackRoute) {
    return <TokenDanceCallback onDone={() => { window.history.replaceState(null, '/', '/'); refreshTdAuth(); setView(AppView.DASHBOARD); }} />;
  }

  if (view === AppView.LOGIN) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="w-full max-w-md">
          {authError && (
            <div className="mb-4 p-4 bg-red-100 text-red-700 rounded-lg text-center">
              {authError}
            </div>
          )}
          {authMode === 'login' ? (
            <Login onLoginSuccess={handleLoginSuccess} onSwitchToRegister={() => setAuthMode('register')} />
          ) : (
            <Register onRegisterSuccess={handleRegisterSuccess} onSwitchToLogin={() => setAuthMode('login')} />
          )}
        </div>
      </div>
    );
  }

  if (view === AppView.CHAT && user && activeModuleId && activeTopicId) {
    const module = APP_DATA.find(m => m.id === activeModuleId);
    const topic = module?.topics.find(t => t.id === activeTopicId);

    if (module && topic) {
      return (
        <ChatRoom 
          module={module} 
          topic={topic} 
          user={user}
          onSaveProgress={handleSaveProgress}
          onBack={() => setView(AppView.DASHBOARD)}
        />
      );
    }
  }

  if (view === AppView.REPORT && user) {
      return <Report user={user} onBack={() => setView(AppView.DASHBOARD)} />
  }

  if (view === AppView.DASHBOARD && user) {
    return (
      <Dashboard
        user={user}
        tdAuthorized={tdAuthorized}
        tdChecked={tdChecked}
        onSelectTopic={handleSelectTopic}
        onViewReport={() => setView(AppView.REPORT)}
        onLogout={handleLogout}
      />
    );
  }

  return <div>Loading...</div>;
};

export default App;