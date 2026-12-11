import { atom } from 'recoil';

export type User = {
  id: string;
  name: string;
  roomId: string;
  email?: string;
  token?: string;
};

export const userAtom = atom<User>({
  key: 'userAtom',
  default: {
    id: localStorage.getItem("syncdoc-user-id") || "",
    name: localStorage.getItem("syncdoc-user-name") || "",
    email: localStorage.getItem("syncdoc-user-email") || "",
    token: localStorage.getItem("syncdoc-token") || "",
    roomId: "",
  },
});