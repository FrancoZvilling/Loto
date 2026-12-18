importScripts('https://www.gstatic.com/firebasejs/10.7.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.7.1/firebase-messaging-compat.js');

const firebaseConfig = {
  apiKey: "AIzaSyCCGpUjcAldkP5p9ww7p1KM1uivME22hb4",
  authDomain: "loto-b3699.firebaseapp.com",
  projectId: "loto-b3699",
  storageBucket: "loto-b3699.firebasestorage.app",
  messagingSenderId: "808776898618",
  appId: "1:808776898618:web:b1bd032cd79f3972ffbd03"
};

firebase.initializeApp(firebaseConfig);

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  console.log('[firebase-messaging-sw.js] Received background message ', payload);
  
  const notificationTitle = payload?.data?.title || 'LOTO';
  const notificationOptions = {
    body: payload?.data?.body || 'Tenés una nueva notificación.',
    icon: '/notification-icon.png',
    badge: '/notification-badge.png',
    data: payload?.data || {}
  };

  self.registration.showNotification(notificationTitle, notificationOptions);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow('/');
      }
      return null;
    })
  );
});
