# VPS-এ চালু করার ধাপ

## আগে যা হাতে রাখবেন

[Supabase](https://supabase.com/dashboard)-এ আপনার Future Web AI প্রজেক্ট খুলে:

- **Project ref:** ঠিকানার `/project/`-এর পরের ২০ অক্ষর।
- **ডাটাবেস পাসওয়ার্ড:** Project Settings → Database → Reset database password।
- **Publishable key** ও **Secret key:** Project Settings → API Keys।

আর লাগবে আপনার Gemini API key। এগুলো কাউকে পাঠাবেন না, চ্যাটেও দেবেন না।

## ১. VPS

Ubuntu 24.04, 2 GB মেমোরি, 20 GB ডিস্ক এবং একটি পাবলিক IPv4 আছে, এমন VPS নিন। কোম্পানির নিজস্ব ফায়ারওয়াল থাকলে 22, 80 ও 443 পোর্ট খোলা রাখুন। কেনার পর IP ও পাসওয়ার্ড পাবেন।

## ২. সার্ভারে ঢোকা

Windows-এ PowerShell খুলে লিখুন (IP-র জায়গায় আপনার সার্ভারের IP):

```
ssh root@IP
```

পাসওয়ার্ড লেখার সময় স্ক্রিনে কিছু দেখা যায় না। `root` দিয়ে ঢুকলে একবার এটি চালান। এতে `fwai` নামে আলাদা ইউজার তৈরি হবে:

```bash
adduser --disabled-password --gecos '' fwai && echo 'fwai ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/fwai && su - fwai
```

## ৩. ইনস্টল

```bash
curl -fsSL https://raw.githubusercontent.com/huzaifahafiz350-glitch/FUTURE-WEB-AI/HEAD/deployment/scripts/install-server.sh -o install.sh && bash install.sh
```

স্ক্রিপ্ট একে একে পাঁচটি তথ্য চাইবে। শেষে ওয়েবসাইটের ঠিকানা দেখাবে।

## ৪. Supabase-এ ঠিকানা বসানো

Authentication → URL Configuration-এ স্ক্রিপ্টের দেখানো **Site URL** ও **Redirect URL** বসিয়ে Save করুন।

## ৫. নিজেকে Super Admin করা

ওয়েবসাইটে রেজিস্ট্রেশন করে ইমেইল নিশ্চিত করুন। Supabase-এর নিজস্ব ইমেইল শুধু আপনার Supabase টিমের ঠিকানায় যেতে পারে, তাই একই ইমেইল ব্যবহার করুন। তারপর সার্ভারে:

```bash
cd ~/future-web-ai && sudo docker compose --env-file .env -f deployment/docker/compose.yml run --rm migrate npm run admin:create -- --email আপনার@ইমেইল
```

## পরে আপডেট

ধাপ ৩-এর `bash install.sh` আবার চালান। সেটিংস আগেরটাই থাকবে। আগে [ব্যাকআপ](BACKUP.md) নিন।
