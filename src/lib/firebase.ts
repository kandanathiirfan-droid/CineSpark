import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// CRITICAL: Explicitly pass firestoreDatabaseId for the provisioned named database
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function formatFirebaseAuthError(error: unknown): string {
  const errObj = error as { code?: string; message?: string } | null;
  const code = errObj?.code || '';
  switch (code) {
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet in Firebase Console. Open Authentication → Sign-in method → Email/Password and turn it on. (auth/operation-not-allowed)';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Please sign in or use Forgot password. (auth/email-already-in-use)';
    case 'auth/invalid-credential':
      return 'Incorrect email or password. Double-check your password or click Forgot password. (auth/invalid-credential)';
    case 'auth/wrong-password':
      return 'Incorrect password. Please try again or click Forgot password. (auth/wrong-password)';
    case 'auth/user-not-found':
      return 'No account found for this email address. Please register first. (auth/user-not-found)';
    case 'auth/invalid-email':
      return 'Please enter a valid email address without extra spaces. (auth/invalid-email)';
    case 'auth/weak-password':
      return 'Password is too weak. Please use at least 6 characters. (auth/weak-password)';
    case 'auth/too-many-requests':
      return 'Too many failed attempts. Wait a moment and try again, or reset your password. (auth/too-many-requests)';
    case 'auth/network-request-failed':
      return 'Network error while reaching Firebase Authentication. Check your connection and try again. (auth/network-request-failed)';
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by your browser. Please allow popups for this site and try again. (auth/popup-blocked)';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized in Firebase Console → Authentication → Settings → Authorized domains. (auth/unauthorized-domain)';
    case 'auth/user-disabled':
      return 'This account has been disabled. Please contact support. (auth/user-disabled)';
    default: {
      if (errObj?.message) {
        return code ? `${errObj.message} (${code})` : errObj.message;
      }
      return 'Authentication failed. Please try again.';
    }
  }
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();
